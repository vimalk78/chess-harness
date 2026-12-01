import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { ChatResult, LlmClient } from "../agents/types";
import type { UciEngine } from "../engine/uci";
import { PLANNER_STRUCTURED_CHECK_PRESET, PLANNER_STRUCTURED_PRESET, PRESETS, RAW_PRESET } from "../harness/presets";
import { askPosition, chanceOf, compare, configKey, dropOf, mcnemar, meanRange, random, report, type Position, type PositionRecord, type PositionSet } from "./positions";

const pos: Position = { id: "t-1", kind: "random", history: ["e4", "e5", "Nf3"], before: { cp: 100, best: "b8c6" } };
const llm = (...texts: string[]): LlmClient & { prompts: string[] } => {
  const prompts: string[] = [];
  return {
    prompts,
    async chat(req: { messages: { content: string }[] }): Promise<ChatResult> {
      prompts.push(req.messages.at(-1)!.content);
      return { text: texts[Math.min(prompts.length, texts.length) - 1], usage: { promptTokens: 1, completionTokens: 5 } };
    },
  };
};
const signal = () => new AbortController().signal;
const engine = (score: { cp?: number; mate?: number }) => ({ search: async () => ({ ...score, bestmove: "a2a3", pv: [] }) }) as unknown as UciEngine;
const rec = (id: string, drop: number, kind: PositionRecord["kind"] = "random"): PositionRecord => ({ id, kind, move: "e4", drop, requests: 1, completionTokens: 0, reasoningChars: 0, ms: 1 });

describe("asking for a move", () => {
  it("gives the harness the real move list and records the move", async () => {
    const m = llm("Nc6");
    const r = await askPosition(pos, RAW_PRESET, { model: "x" }, m, signal());
    expect(m.prompts[0]).toContain("1. e4 e5 2. Nf3");
    expect(r).toMatchObject({ id: "t-1", move: "Nc6", requests: 1, completionTokens: 5 });
  });

  it("reads moves written as squares", async () => {
    expect((await askPosition(pos, RAW_PRESET, { model: "x" }, llm("b8c6"), signal())).move).toBe("Nc6");
  });

  it("tries again after an illegal move, as the referee does, then gives up", async () => {
    const m = llm("Qh4", "Nc6");
    const bad = llm("Kd4");
    expect(await askPosition(pos, RAW_PRESET, { model: "x" }, llm("Ke4", "Nc6"), signal())).toMatchObject({ move: "Nc6", requests: 2 });
    expect((await askPosition(pos, RAW_PRESET, { model: "x" }, m, signal())).move).toBe("Qh4"); // legal, however poor
    expect(await askPosition(pos, RAW_PRESET, { model: "x" }, bad, signal())).toMatchObject({ move: null, requests: 3 });
  });

  it("throws on an API error, so the position is asked again later", async () => {
    const down: LlmClient = { chat: () => Promise.reject(new Error("down")) };
    await expect(askPosition(pos, RAW_PRESET, { model: "x" }, down, signal())).rejects.toThrow("down");
  });

  it("counts move-check warnings", async () => {
    const hang = ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6"];
    const json = (move: string) => JSON.stringify({ threats: "", opponent_best_move: { move: "", why: "" }, candidates: [], choice: "", notes: "n", move });
    const r = await askPosition({ ...pos, history: hang }, PLANNER_STRUCTURED_CHECK_PRESET, { model: "x" }, llm(json("Ba6"), json("d3")), signal());
    expect(r).toMatchObject({ move: "d3", warned: 1, requests: 2 });
  });
});

describe("judging a move", () => {
  it("loses nothing on the engine's own move, whatever the second search says", async () => {
    expect(await dropOf(pos, "Nc6", engine({ cp: 900 }), 12)).toBe(0);
  });

  it("measures the winning chance given away, from the mover's side", async () => {
    // +100 for Black before; after a bad move White stands at +300.
    expect(await dropOf(pos, "f6", engine({ cp: 300 }), 12)).toBeCloseTo(59.1 - 24.9, 0);
    expect(await dropOf(pos, "f6", engine({ cp: -150 }), 12)).toBe(0);
    expect(await dropOf(pos, "f6", engine({ mate: 2 }), 12)).toBeGreaterThan(50);
  });

  it("needs no engine when the move ends the game", async () => {
    const mating: Position = { id: "m", kind: "random", history: ["f3", "e5", "g4"], before: { mate: 1, best: "d8h4" } };
    expect(await dropOf({ ...mating, before: { cp: 50, best: "a7a6" } }, "Qh4#", {} as UciEngine, 12)).toBe(0);
  });

  it("reads mates as won or lost", () => {
    expect(chanceOf({ mate: 3 })).toBeGreaterThan(97);
    expect(chanceOf({ mate: -3 })).toBeLessThan(3);
    expect(chanceOf({ cp: 0 })).toBe(50);
  });
});

describe("comparing two runs", () => {
  it("pairs them position by position and ignores the ones only one answered", () => {
    const a = [rec("1", 20), rec("2", 0), rec("3", 15), rec("4", 50)];
    const b = [rec("1", 0), rec("2", 12), rec("3", 30), rec("5", 50)];
    expect(compare(a, b)).toMatchObject({ n: 3, badA: 2, badB: 2, onlyA: 1, onlyB: 1, p: 1 });
  });

  it("splits by kind", () => {
    const a = [rec("1", 20), rec("2", 20, "human-error")];
    expect(compare(a, [rec("1", 0), rec("2", 20, "human-error")], "human-error")).toMatchObject({ n: 1, badA: 1, badB: 1 });
  });

  it("computes the exact McNemar test", () => {
    expect(mcnemar(0, 0)).toBe(1);
    expect(mcnemar(5, 5)).toBe(1);
    expect(mcnemar(10, 2)).toBeCloseTo(0.0386, 4);
    expect(mcnemar(2, 10)).toBeCloseTo(mcnemar(10, 2));
    expect(mcnemar(0, 6)).toBeCloseTo(0.03125);
  });

  it("gives repeatable ranges", () => {
    const xs = Array.from({ length: 50 }, (_, i) => (i % 5) - 2);
    expect(meanRange(xs)).toEqual(meanRange(xs));
    expect(meanRange(xs)[0]).toBeLessThan(0);
    expect(meanRange(xs)[1]).toBeGreaterThan(0);
    expect(meanRange([])).toEqual([0, 0]);
    expect(random(1)()).toBe(random(1)());
  });

  it("shows no scores at all for an unfinished run, however good it looks", () => {
    const a = Array.from({ length: 10 }, (_, i) => rec(String(i), 20));
    const b = Array.from({ length: 10 }, (_, i) => rec(String(i), 0));
    const runs = [{ name: "base", records: a }, { name: "new", records: b }];
    expect(report(runs, 20)).toContain("no scores yet (10 of 20");
    expect(report(runs, 20)).not.toMatch(/better|bad moves|mean loss/);
    expect(report(runs, 10)).toContain("new is better here");
    expect(report([runs[0], { name: "same", records: a }], 10)).toContain("No difference in bad moves shown");
  });
});

describe("configKey", () => {
  it("changes with what the harness does, not with its name or description", () => {
    const p = PLANNER_STRUCTURED_PRESET;
    expect(configKey({ ...p, name: "x", description: "y", id: "z" })).toBe(configKey(p));
    expect(configKey({ ...p, systemPrompt: p.systemPrompt + " " })).not.toBe(configKey(p));
    expect(new Set(PRESETS.map(configKey)).size).toBe(PRESETS.length);
  });
});

describe("positions/", () => {
  const files = import.meta.glob<PositionSet>("../../positions/*.json", { eager: true, import: "default" });
  const sets = Object.values(files);

  it("has a dev and a final set, from different games", () => {
    expect(sets.map((s) => s.name).sort()).toEqual(["dev", "final"]);
    const openings = sets.map((s) => new Set(s.positions.map((p) => p.history.join(" "))));
    expect([...openings[0]].filter((h) => openings[1].has(h))).toEqual([]);
  });

  for (const set of sets) {
    it(`${set.name}: 200 legal, undecided positions, half of each kind`, () => {
      expect(set.positions).toHaveLength(200);
      expect(set.positions.filter((p) => p.kind === "human-error")).toHaveLength(100);
      expect(new Set(set.positions.map((p) => p.id)).size).toBe(200);
      for (const p of set.positions) {
        const chess = new Chess();
        for (const m of p.history) chess.move(m);
        expect(chess.moves().length).toBeGreaterThanOrEqual(5);
        expect(chess.moves({ verbose: true }).some((m) => m.from + m.to + (m.promotion ?? "") === p.before.best)).toBe(true);
        expect(chanceOf(p.before)).toBeGreaterThanOrEqual(20);
        expect(chanceOf(p.before)).toBeLessThanOrEqual(80);
      }
    });
  }
});
