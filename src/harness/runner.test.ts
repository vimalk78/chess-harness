import { Chess } from "chess.js";
import { describe, expect, it, vi } from "vitest";
import type { AgentDeps, ChatMessage, GameView, LlmClient, StreamDelta } from "../agents/types";
import type { HarnessConfig } from "./config";
import { HARNESSED_PRESET, PLANNER_NOTES_PRESET, PLANNER_STRUCTURED_CHECK_PRESET, PLANNER_STRUCTURED_PRESET, RAW_PRESET, TACTICAL_PRESET } from "./presets";
import { createHarnessAgent, renderPrompts } from "./runner";

function fakeLlm(replies: string[], reasoning?: string) {
  const calls: ChatMessage[][] = [];
  const llm: LlmClient = {
    chat: vi.fn<LlmClient["chat"]>(async (req) => {
      calls.push(req.messages.map((m) => ({ ...m })));
      req.onDelta?.({ reasoning: "thinking…" });
      req.onDelta?.({ content: replies[calls.length - 1] ?? "" });
      return { text: replies[calls.length - 1] ?? "", usage: { promptTokens: 10, completionTokens: 5 }, reasoning };
    }),
  };
  return { llm, calls };
}

function view(history: string[], extra: Partial<GameView> = {}): GameView {
  const chess = new Chess();
  for (const m of history) chess.move(m);
  return {
    history,
    fen: chess.fen(),
    legalMoves: chess.moves(),
    myColor: chess.turn(),
    previousAttempts: [],
    signal: new AbortController().signal,
    ...extra,
  };
}

const deps = (llm: LlmClient): AgentDeps => ({ llm, waitForHumanMove: async () => "e4" });
const run = (config: HarnessConfig, llm: LlmClient, game: GameView) => createHarnessAgent(config, { model: "m" }, deps(llm)).nextMove(game);

describe("Raw preset", () => {
  it("sends exactly today's Raw prompt: PGN only, no system message", async () => {
    const { llm, calls } = fakeLlm(["I'll play Nf3"]);
    const res = await run(RAW_PRESET, llm, view(["e4", "e5"]));
    expect(res.move).toBe("Nf3");
    expect(calls[0]).toEqual([
      {
        role: "user",
        content:
          "You are playing chess as White. The game so far in PGN: 1. e4 e5\nReply with only your next move in standard algebraic notation.",
      },
    ]);
  });

  it("passes referee rejections through {{errors}} and does not check legality", async () => {
    const { llm, calls } = fakeLlm(["Ke5"]);
    const res = await run(RAW_PRESET, llm, view([], { previousAttempts: [{ move: "e5", error: "e5 is not a legal move in this position" }] }));
    expect(res.move).toBe("Ke5");
    expect(calls[0][0].content).toMatch(/notation\.\nYour move e5 was rejected: e5 is not a legal move in this position\. Try again\.$/);
  });

  it("returns the raw text when no move can be found, so the referee can reject it", async () => {
    const { llm } = fakeLlm(["I resign."]);
    expect((await run(RAW_PRESET, llm, view([]))).move).toBe("I resign.");
  });
});

describe("Harnessed preset", () => {
  it("sends system prompt, FEN, board and legal moves", async () => {
    const { llm, calls } = fakeLlm(["Threats: none.\nMOVE: Nf3"]);
    const res = await run(HARNESSED_PRESET, llm, view(["e4", "e5"]));
    expect(res.move).toBe("Nf3");
    const [system, user] = calls[0];
    expect(system).toMatchObject({ role: "system", content: expect.stringContaining("Opportunities") });
    expect(user.content).toContain("FEN: rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq");
    expect(user.content).toContain("r  n  b  q  k  b  n  r");
    expect(user.content).toContain("Legal moves: a3, a4");
    expect(user.content).not.toContain("Board facts");
  });

  it("re-asks with {{problem}} when the pre-check fails", async () => {
    const { llm, calls } = fakeLlm(["MOVE: Ke3", "MOVE: d4"]);
    const res = await run(HARNESSED_PRESET, llm, view([]));
    expect(res.move).toBe("d4");
    expect(calls[1].at(-2)).toEqual({ role: "assistant", content: "MOVE: Ke3" });
    expect(calls[1].at(-1)!.content).toMatch(/^Ke3 is not legal in this position\. Choose one move from this list/);
  });

  it("falls back to a random legal move and says so", async () => {
    const { llm } = fakeLlm(["hmm", "MOVE: Ke3", "still thinking"]);
    const game = view([]);
    const res = await run(HARNESSED_PRESET, llm, game);
    expect(llm.chat).toHaveBeenCalledTimes(3);
    expect(game.legalMoves).toContain(res.move);
    expect(res.log.at(-1)).toMatchObject({ kind: "note", text: expect.stringMatching(/random legal move/) });
  });

  it("accepts UCI and returns SAN", async () => {
    const { llm } = fakeLlm(["MOVE: g1f3"]);
    expect((await run(HARNESSED_PRESET, llm, view([]))).move).toBe("Nf3");
  });
});

describe("Tactical preset", () => {
  it("adds attacks, captures and checks", async () => {
    const { llm, calls } = fakeLlm(["MOVE: Nxd8"]);
    const res = await run(TACTICAL_PRESET, llm, view(["Nf3", "e5", "Nxe5", "Nf6", "Nxf7", "Nc6"]));
    expect(res.move).toBe("Nxd8");
    expect(calls[0][1].content).toContain("Your captures: Nxd8 (takes queen), Nxh8 (takes rook)");
    expect(calls[0][1].content).toContain("- knight f7: attacked by king e8; defended by nothing  <- UNDEFENDED");
  });
});

describe("harness runner", () => {
  const custom: HarnessConfig = { ...HARNESSED_PRESET, id: "c", name: "Custom", maxReasks: 1, fallback: "submit" };

  it("submit fallback hands the last answer to the referee", async () => {
    const { llm } = fakeLlm(["MOVE: Ke3", "MOVE: Qh7"]);
    const res = await run(custom, llm, view([]));
    expect(res.move).toBe("Qh7");
    expect(res.log.at(-1)).toMatchObject({ kind: "note", text: expect.stringMatching(/submitting the last answer/) });
  });

  it("omits the system message when the system prompt is empty", async () => {
    const { llm, calls } = fakeLlm(["MOVE: e4"]);
    await run({ ...custom, systemPrompt: "" }, llm, view([]));
    expect(calls[0].map((m) => m.role)).toEqual(["user"]);
  });

  it("streams deltas with a start marker before each call", async () => {
    const { llm } = fakeLlm(["MOVE: Ke3", "MOVE: e4"]);
    const deltas: StreamDelta[] = [];
    await run(custom, llm, view([], { onStream: (d) => deltas.push(d) }));
    expect(deltas).toEqual([
      { start: true },
      { reasoning: "thinking…" },
      { content: "MOVE: Ke3" },
      { start: true },
      { reasoning: "thinking…" },
      { content: "MOVE: e4" },
    ]);
  });

  it("keeps reasoning in the log", async () => {
    const { llm } = fakeLlm(["MOVE: e4"], "deep thoughts");
    const res = await run(custom, llm, view([]));
    expect(res.log[1]).toMatchObject({ kind: "response", reasoning: "deep thoughts" });
  });

  it("renderPrompts fills variables for the preview", () => {
    const p = renderPrompts({ ...custom, systemPrompt: "Play as {{side}}", turnPrompt: "{{last_move}} / {{unknown}}" }, view(["e4"]));
    expect(p).toEqual({ system: "Play as Black", user: "White played e4 / {{unknown}}" });
  });
});

describe("stopped replies (loop guard)", () => {
  it("logs the stop, sends back only the start of the reply, and asks for a short answer", async () => {
    const calls: ChatMessage[][] = [];
    const looping = "Is Qxb2 safe? " + "Q? ".repeat(2000);
    const llm: LlmClient = {
      chat: async (req) => {
        calls.push(req.messages.map((m) => ({ ...m })));
        return calls.length === 1
          ? { text: looping, cutOff: { reason: "loop", sample: "Q?" } }
          : { text: "MOVE: Nf3", usage: { promptTokens: 10, completionTokens: 5 } };
      },
    };
    const res = await run(HARNESSED_PRESET, llm, view([]));
    expect(res.move).toBe("Nf3");
    expect(res.log).toContainEqual(expect.objectContaining({ kind: "response", stopped: expect.stringMatching(/repeating itself/) }));
    expect(res.log).toContainEqual(expect.objectContaining({ kind: "note", text: expect.stringMatching(/^Stopped the reply: it was repeating itself \("Q\?…"\)/) }));
    const second = calls[1];
    const sentBack = second[second.length - 2];
    expect(sentBack.role).toBe("assistant");
    expect(sentBack.content.length).toBeLessThan(1600);
    expect(sentBack.content).toMatch(/\[cut off\]$/);
    expect(second[second.length - 1].content).toMatch(/^Your reply was stopped because it kept repeating itself\. Don't analyze everything again: decide now and answer briefly\./);
  });
});

describe("replies that hit the provider's length limit", () => {
  const outOfRoom = (then: string): LlmClient => {
    let n = 0;
    return {
      chat: async () => (n++ === 0 ? { text: "", reasoning: "Let's reconstruct the position…", hitTokenLimit: true } : { text: then }),
    };
  };

  it("re-asks with the reason when the harness pre-checks", async () => {
    const calls: ChatMessage[][] = [];
    const inner = outOfRoom("MOVE: Nf3");
    const llm: LlmClient = { chat: async (req) => (calls.push(req.messages.map((m) => ({ ...m }))), inner.chat(req)) };
    const res = await run(HARNESSED_PRESET, llm, view([]));
    expect(res.move).toBe("Nf3");
    expect(res.log).toContainEqual({ kind: "note", text: "The reply ended at the provider's limit on reply length." });
    expect(calls[1].at(-1)!.content).toMatch(/^Your reply hit the limit on reply length before you gave a move\. Don't analyze everything again/);
  });

  it("tells the referee why there is no move when the harness doesn't pre-check", async () => {
    const res = await run(RAW_PRESET, outOfRoom("Nf3"), view([]));
    expect(res.move).toBe("");
    expect(res.noMoveReason).toMatch(/^your reply hit the limit on reply length before you gave a move; don't analyze everything again/);
  });

  it("asks for the notes again when the harness keeps notes, so last move's plan isn't left in place", async () => {
    const calls: ChatMessage[][] = [];
    const inner = outOfRoom("NOTES: push the c-pawn\nMOVE: Nf3");
    const llm: LlmClient = { chat: async (req) => (calls.push(req.messages.map((m) => ({ ...m }))), inner.chat(req)) };
    const res = await run(PLANNER_NOTES_PRESET, llm, view([]));
    expect(res.move).toBe("Nf3");
    expect(calls[1].at(-1)!.content).toMatch(/answer briefly\. Before the MOVE line, write your "NOTES:" line for next move, in a few words\. Choose one move/);
    expect(res.log).toContainEqual({ kind: "notes", text: "push the c-pawn" });
  });

  it("doesn't ask for notes when the harness keeps none", async () => {
    const calls: ChatMessage[][] = [];
    const inner = outOfRoom("MOVE: Nf3");
    const llm: LlmClient = { chat: async (req) => (calls.push(req.messages.map((m) => ({ ...m }))), inner.chat(req)) };
    await run(HARNESSED_PRESET, llm, view([]));
    expect(calls[1].at(-1)!.content).not.toMatch(/NOTES/);
  });

  it("gives no reason when the reply still had a move in it", async () => {
    const llm: LlmClient = { chat: async () => ({ text: "Nf3", hitTokenLimit: true }) };
    const res = await run(RAW_PRESET, llm, view([]));
    expect(res).toMatchObject({ move: "Nf3" });
    expect(res.noMoveReason).toBeUndefined();
  });
});

describe("structured (JSON) replies", () => {
  const json = (move: string, notes = "push the c-pawn") =>
    JSON.stringify({ threats: "none", opponent_best_move: { move: "Nf6", why: "develops" }, candidates: [{ move, idea: "centre", opponent_best_reply: "e5", verdict: "equal" }], choice: "best", notes, move });

  it("sends the schema with this turn's legal moves, and reads the move and notes from the JSON", async () => {
    const formats: unknown[] = [];
    const llm: LlmClient = { chat: async (req) => (formats.push(req.responseFormat), { text: json("e4") }) };
    const g = view([]);
    const res = await run(PLANNER_STRUCTURED_PRESET, llm, g);
    expect(res.move).toBe("e4");
    expect(res.log).toContainEqual({ kind: "notes", text: "push the c-pawn" });
    const f = formats[0] as { name: string; schema: { properties: { move: { enum: string[] } } } };
    expect(f.name).toBe("chess_move");
    expect(f.schema.properties.move.enum).toEqual(g.legalMoves);
  });

  it("falls back to a MOVE line when the reply isn't JSON", async () => {
    const res = await run(PLANNER_STRUCTURED_PRESET, { chat: async () => ({ text: "I'll go with MOVE: d4" }) }, view([]));
    expect(res.move).toBe("d4");
  });

  it("re-asks for the JSON when no move can be read, without the NOTES-line reminder", async () => {
    const calls: ChatMessage[][] = [];
    let n = 0;
    const llm: LlmClient = { chat: async (req) => (calls.push(req.messages.map((m) => ({ ...m }))), { text: n++ ? json("Nf3") : "hmm" }) };
    const res = await run(PLANNER_STRUCTURED_PRESET, llm, view([]));
    expect(res.move).toBe("Nf3");
    const reask = calls[1].at(-1)!.content;
    expect(reask).toMatch(/^I couldn't read a move from your reply\. Answer with the JSON object; its "move" must be one of the legal moves\. Answer with the JSON object again/);
    expect(reask).not.toMatch(/NOTES/);
  });

  it("puts the same JSON template in every model's prompt, and notes when the format wasn't enforced", async () => {
    const { system } = renderPrompts(PLANNER_STRUCTURED_PRESET, view([]));
    expect(system).toMatch(/Reply with only a JSON object, no other text, in this form \(candidates: up to three\):\n\{"threats":/);
    expect(system).toMatch(/"notes":"…","move":"<one of your legal moves>"\}$/);
    const res = await run(PLANNER_STRUCTURED_PRESET, { chat: async () => ({ text: json("e4"), jsonEnforcement: "prompt" }) }, view([]));
    expect(res.move).toBe("e4");
    expect(res.log).toContainEqual({ kind: "note", text: "JSON asked for in the prompt only: this model's providers don't support structured outputs." });
  });

  it("sends no schema for text harnesses", async () => {
    const formats: unknown[] = [];
    await run(HARNESSED_PRESET, { chat: async (req) => (formats.push(req.responseFormat), { text: "MOVE: e4" }) }, view([]));
    expect(formats).toEqual([undefined]);
  });
});

describe("Move check", () => {
  // 6.Qc4?? exf3 from a batch game: the e4 pawn takes the f3 knight.
  const QC4 = "rnbqkb1r/ppp1n1pp/8/3P1p2/4p3/2N2N2/PPPPQPPP/R1B1KB1R w KQkq - 2 6";
  const at = (fen: string): GameView => {
    const chess = new Chess(fen);
    return { history: [], fen, legalMoves: chess.moves(), myColor: chess.turn(), previousAttempts: [], signal: new AbortController().signal };
  };
  const json = (move: string) => JSON.stringify({ threats: "", opponent_best_move: { move: "", why: "" }, candidates: [], choice: "", notes: "plan", move });

  it("is the only difference between Planner + structured and its move-check version", () => {
    const { id: _a, name: _b, description: _c, moveCheck, ...withCheck } = PLANNER_STRUCTURED_CHECK_PRESET;
    const { id: _d, name: _e, description: _f, ...without } = PLANNER_STRUCTURED_PRESET;
    expect(moveCheck).toBe(true);
    expect(withCheck).toEqual(without);
  });

  it("warns once about a move that loses material, and plays the move chosen after the warning", async () => {
    const { llm, calls } = fakeLlm([json("Qc4"), json("Nd4")]);
    const res = await run(PLANNER_STRUCTURED_CHECK_PRESET, llm, at(QC4));
    expect(res.move).toBe("Nd4");
    expect(calls).toHaveLength(2);
    expect(calls[1].at(-2)).toEqual({ role: "assistant", content: json("Qc4") });
    expect(calls[1].at(-1)!.content).toMatch(/^Move check \(from the rules, not an engine\): After Qc4, your opponent can play exf3, taking your knight with a pawn\./);
    expect(res.log.find((e) => e.kind === "moveCheck")).toMatchObject({ move: "Qc4" });
  });

  it("lets the model keep its move, without warning again", async () => {
    const { llm, calls } = fakeLlm([json("Qc4"), json("Qc4")]);
    const res = await run(PLANNER_STRUCTURED_CHECK_PRESET, llm, at(QC4));
    expect(res.move).toBe("Qc4");
    expect(calls).toHaveLength(2);
  });

  it("checks only once per turn, even if the second choice also loses material", async () => {
    const { llm, calls } = fakeLlm([json("Qc4"), json("Qb5+")]);
    expect((await run(PLANNER_STRUCTURED_CHECK_PRESET, llm, at(QC4))).move).toBe("Qb5+");
    expect(calls).toHaveLength(2);
  });

  it("stays quiet for a safe move, and is off in harnesses without it", async () => {
    const safe = fakeLlm([json("Ng5")]);
    expect((await run(PLANNER_STRUCTURED_CHECK_PRESET, safe.llm, at(QC4))).move).toBe("Ng5");
    expect(safe.calls).toHaveLength(1);
    const off = fakeLlm([json("Qc4")]);
    expect((await run(PLANNER_STRUCTURED_PRESET, off.llm, at(QC4))).move).toBe("Qc4");
    expect(off.calls).toHaveLength(1);
  });

  it("says nothing about a forced move", async () => {
    // 35.Kh2 was White's only move, and it allows Qg3#.
    const forced = at("6k1/1p3pp1/2p4p/p1P2R2/6P1/4q2P/PPQ3K1/6r1 w - - 10 35");
    expect(forced.legalMoves).toEqual(["Kh2"]);
    const { llm, calls } = fakeLlm([json("Kh2")]);
    expect((await run(PLANNER_STRUCTURED_CHECK_PRESET, llm, forced)).move).toBe("Kh2");
    expect(calls).toHaveLength(1);
  });

  it("doesn't use up the pre-check's re-asks, and works with text replies and no pre-check", async () => {
    const noReasks = fakeLlm([json("Qc4"), json("Nd4")]);
    expect((await run({ ...PLANNER_STRUCTURED_CHECK_PRESET, maxReasks: 0 }, noReasks.llm, at(QC4))).move).toBe("Nd4");
    const text = fakeLlm(["Qc4", "d3"]);
    const res = await run({ ...RAW_PRESET, moveCheck: true }, text.llm, at(QC4));
    expect(res.move).toBe("d3");
    expect(text.calls[1].at(-1)!.content).toMatch(/End with "MOVE: <san>": Qc4 or another legal move\.$/);
  });
});
