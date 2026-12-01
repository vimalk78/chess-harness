// The batch runner's core: plays one game with no browser, the same way the site does (same
// referee, harnesses, OpenRouter client and Stockfish build), then reviews it and builds the
// same result file and transcript that "Submit result…" makes. scripts/arena.mjs drives it.

import { engineDefinition, engineLevel, ENGINE_NAME } from "../agents/engine";
import { getAgent, harnessConfigFor } from "../agents/registry";
import type { AgentDeps, Color, LlmClient } from "../agents/types";
import type { UciEngine } from "../engine/uci";
import { buildPgn } from "../game/pgn";
import { GameRunner, type GameEvent } from "../game/referee";
import { buildResultFile, resultFileName, type ResultFile } from "../game/resultFile";
import { evaluatePositions, REVIEW_DEPTH, reviewMoves } from "../game/review";
import type { SavedGame, SideConfig } from "../game/savedGame";
import { buildTranscript } from "../game/transcript";
import { ALL_PRESETS, COMMUNITY } from "../harness/presets";
import { sideLabel } from "../ui/useGame";

export interface PlayOptions {
  sides: Record<Color, SideConfig>;
  llm: LlmClient;
  /** This game's own engine (for an engine side). */
  engine: UciEngine;
  arenaVersion: string;
  /** API failures in a row before the game is given up (the referee pauses on each). */
  maxErrors?: number;
  /** Wait before replaying a turn after an API failure. */
  retryDelayMs?: number;
  /** Every referee event, with the game as it stands (also its saved form, for writing logs). */
  onEvent?: (event: GameEvent, game: SavedGame) => void;
  /** Aborting stops the game (it ends unfinished, result "*"). */
  signal?: AbortSignal;
}

/** Throws unless the agent can be played here (presets, community harnesses, Stockfish). */
export function checkAgent(agentId: string): void {
  if (agentId === "human") throw new Error("The batch runner can't play Human.");
  if (agentId.startsWith("custom:")) throw new Error(`${agentId}: harnesses saved in a browser aren't available here; use a preset or community harness id.`);
  getAgent(agentId);
}

const needsModel = (agentId: string) => getAgent(agentId).needsModel;

/** The side as it is saved: the model and effort only for model agents. */
export function sideConfig(agentId: string, model: string, effort: SideConfig["effort"] = ""): SideConfig {
  return needsModel(agentId) ? { agentId, model, effort } : { agentId, model: "", effort: "" };
}

/** Plays one game to the end (or until it is given up) and returns it in its saved form. */
export async function playGame(opts: PlayOptions): Promise<SavedGame> {
  const { sides, llm, engine } = opts;
  const harnesses = { w: harnessConfigFor(sides.w.agentId), b: harnessConfigFor(sides.b.agentId) };
  const now = Date.now();
  const game: SavedGame = {
    version: 1,
    startedAt: now,
    savedAt: now,
    sides,
    labels: { w: sideLabel(sides.w, harnesses.w), b: sideLabel(sides.b, harnesses.b) },
    harnesses,
    history: [],
    result: null,
    reason: null,
    events: [],
    arenaVersion: opts.arenaVersion,
  };
  const deps: AgentDeps = {
    llm,
    waitForHumanMove: () => Promise.reject(new Error("The batch runner can't play Human.")),
  };
  const make = (c: Color) => {
    const s = sides[c];
    const elo = engineLevel(s.agentId);
    const def = elo !== undefined ? engineDefinition(elo, () => engine) : getAgent(s.agentId);
    return def.create({ model: s.model.trim(), reasoningEffort: s.effort || undefined }, deps);
  };

  const maxErrors = opts.maxErrors ?? 6;
  const retryDelayMs = opts.retryDelayMs ?? 60_000;
  let errorsInARow = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  const runner: GameRunner = new GameRunner({ white: make("w"), black: make("b") }, (event) => {
    game.events.push({ t: Date.now(), event });
    game.savedAt = Date.now();
    if (event.type === "move") {
      game.history = event.history;
      errorsInARow = 0;
    }
    if (event.type === "gameOver") {
      game.result = event.result;
      game.reason = event.reason;
    }
    opts.onEvent?.(event, game);
    if (event.type === "paused" && event.reason === "error") {
      errorsInARow++;
      if (errorsInARow >= maxErrors) runner.stop();
      else retryTimer = setTimeout(() => runner.resume(), retryDelayMs);
    }
  });
  const onAbort = () => runner.stop();
  opts.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await runner.start();
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    if (retryTimer) clearTimeout(retryTimer);
  }
  return game;
}

export const pgnOf = (game: SavedGame) =>
  buildPgn(game.history, { white: game.labels.w, black: game.labels.b, result: game.result ?? "*", termination: game.reason ?? undefined });

/**
 * A finished game's result file (with Stockfish's review), its file name and its transcript,
 * exactly as "Submit result…" builds them.
 */
export async function buildResult(
  game: SavedGame,
  engine: UciEngine,
  opts: { arenaVersion: string; submittedBy?: string; comment?: string },
): Promise<{ ok: true; file: ResultFile; name: string; transcript: string } | { ok: false; error: string }> {
  const evals = await evaluatePositions(game.history, engine);
  const review = reviewMoves(game.history, evals, ENGINE_NAME, REVIEW_DEPTH);
  const pgn = pgnOf(game);
  const built = buildResultFile(game, { pgn, review, presets: ALL_PRESETS, community: COMMUNITY, ...opts });
  if (!built.ok) return built;
  return { ok: true, file: built.file, name: resultFileName(built.file), transcript: buildTranscript(game, pgn) };
}
