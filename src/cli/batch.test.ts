import { Chess } from "chess.js";
import { describe, expect, it } from "vitest";
import type { ChatResult, LlmClient } from "../agents/types";
import type { UciEngine } from "../engine/uci";
import { checkAgent, playGame, sideConfig } from "./batch";

/** A fake model for the Raw preset: reads the PGN from the prompt and plays a capture if it can. */
function fakeLlm(failures = 0): LlmClient & { calls: number } {
  let left = failures;
  const llm = {
    calls: 0,
    async chat(req: { messages: { content: string }[] }): Promise<ChatResult> {
      llm.calls++;
      if (left > 0) {
        left--;
        throw new Error("upstream overloaded");
      }
      const prompt = req.messages.at(-1)!.content;
      const pgn = /PGN: (.*)\n/.exec(prompt)?.[1] ?? "";
      const chess = new Chess();
      if (!pgn.startsWith("(")) chess.loadPgn(pgn);
      const moves = chess.moves();
      return { text: moves.find((m) => m.includes("x")) ?? moves[0] };
    },
  };
  return llm;
}

const noEngine = {} as UciEngine;
const sides = { w: sideConfig("raw", "fake/model"), b: sideConfig("raw", "fake/model") };

describe("batch runner core", () => {
  it("plays a whole game and keeps it in its saved form", async () => {
    const game = await playGame({ sides, llm: fakeLlm(), engine: noEngine, arenaVersion: "test" });
    expect(game.result).not.toBeNull();
    expect(game.result).not.toBe("*");
    expect(game.history.length).toBeGreaterThan(0);
    expect(game.labels.w).toBe("Raw · fake/model"); // as the site labels it
    expect(game.arenaVersion).toBe("test");
    expect(game.events.at(-1)!.event.type).toBe("gameOver");
  });

  it("retries a turn after an API error, and gives up after too many in a row", async () => {
    const llm = fakeLlm(2);
    const retried = await playGame({ sides, llm, engine: noEngine, arenaVersion: "test", retryDelayMs: 1 });
    expect(retried.result).not.toBe("*");
    expect(retried.events.filter((e) => e.event.type === "paused")).toHaveLength(2);

    const gaveUp = await playGame({ sides, llm: fakeLlm(10), engine: noEngine, arenaVersion: "test", retryDelayMs: 1, maxErrors: 3 });
    expect(gaveUp.result).toBe("*");
    expect(gaveUp.history).toEqual([]);
  });

  it("stops when aborted", async () => {
    const ctrl = new AbortController();
    const game = playGame({
      sides,
      llm: fakeLlm(),
      engine: noEngine,
      arenaVersion: "test",
      signal: ctrl.signal,
      onEvent: (e) => e.type === "move" && e.history.length === 4 && ctrl.abort(),
    });
    expect((await game).result).toBe("*");
    expect((await game).history).toHaveLength(4);
  });

  it("only plays agents that exist here", () => {
    expect(() => checkAgent("human")).toThrow(/Human/);
    expect(() => checkAgent("custom:mine")).toThrow(/browser/);
    expect(() => checkAgent("nope")).toThrow(/Unknown agent/);
    expect(() => checkAgent("stockfish:1600")).not.toThrow();
    expect(sideConfig("stockfish:1600", "some/model", "high")).toEqual({ agentId: "stockfish:1600", model: "", effort: "" });
  });
});
