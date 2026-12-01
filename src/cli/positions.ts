// The position test's core: asks harnesses for one move in each of a fixed set of positions and
// judges the move with Stockfish. Unlike games, every position counts (all are undecided
// middlegames), and every harness answers the same ones, so two harnesses can be compared move
// for move. The sets come from public human games, not from the arena's own, so an idea taken
// from our losses isn't tested on those losses. scripts/positions.mjs drives it.

import { Chess } from "chess.js";
import type { AgentResult, LlmClient, ReasoningEffort } from "../agents/types";
import type { UciEngine } from "../engine/uci";
import { sanToUci } from "../engine/uci";
import { reviewMoves, winPercent, type PositionEval } from "../game/review";
import type { HarnessConfig } from "../harness/config";
import { createHarnessAgent } from "../harness/runner";

/** A move is bad when it gives away this much winning chance: the review's "mistake" or worse. */
export const BAD_DROP = 10;
const MAX_ATTEMPTS = 3; // as the referee allows

/** random: any undecided position. human-error: one where the human to move then made a bad move. */
export type PositionKind = "random" | "human-error";

export interface Position {
  id: string;
  kind: PositionKind;
  /** SAN moves from the start, so the prompt's move list is real. */
  history: string[];
  /** Stockfish's view of the position, from the side to move. */
  before: PositionEval;
}

export interface PositionSet {
  name: string;
  source: string;
  seed: number;
  depth: number;
  positions: Position[];
}

/** One harness's answer to one position (a line of the run's .jsonl file). */
export interface PositionRecord {
  id: string;
  kind: PositionKind;
  /** The move in SAN; null when there was no legal move in MAX_ATTEMPTS tries. */
  move: string | null;
  /** Winning chance given away (0-100). No legal move counts as everything that was left. */
  drop: number;
  requests: number;
  completionTokens: number;
  reasoningChars: number;
  /** The harness fell back to a random legal move. */
  random?: true;
  /** Replies the app stopped (a loop, or far too long). */
  stopped?: number;
  /** Move-check warnings. */
  warned?: number;
  ms: number;
}

/** Identifies what a harness does (not its name or description): a changed prompt starts a new run. */
export function configKey(config: HarnessConfig): string {
  const { id: _i, name: _n, description: _d, author: _a, builder: _b, ...does } = config;
  const text = JSON.stringify(Object.entries(does).sort(([a], [b]) => (a < b ? -1 : 1)));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

/** The winning chance (0-100) lost by playing `san`, judged exactly as the game review does. */
export async function dropOf(pos: Position, san: string, engine: UciEngine, depth: number): Promise<number> {
  const chess = new Chess();
  for (const m of pos.history) chess.move(m);
  const history = [...pos.history, chess.move(san).san];
  let after: PositionEval;
  if (chess.isCheckmate()) after = { mate: 0 };
  else if (chess.isDraw()) after = { cp: 0 };
  else {
    const r = await engine.search({ moves: sanToUci(history), options: { UCI_LimitStrength: false }, depth, newGame: true });
    after = { cp: r.cp, mate: r.mate, best: r.bestmove };
  }
  const filler: PositionEval[] = pos.history.map(() => ({ cp: 0 }));
  return reviewMoves(history, [...filler, pos.before, after], "", depth).moves.at(-1)!.winDrop;
}

/** The winning chance of the side to move, from its evaluation. */
export function chanceOf(e: PositionEval): number {
  if (e.mate !== undefined) return winPercent(e.mate > 0 ? 1000 : -1000);
  return winPercent(Math.max(-1000, Math.min(1000, e.cp ?? 0)));
}

function legal(fen: string, move: string): string | null {
  const text = move.trim();
  const uci = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/i.exec(text);
  try {
    const m = uci ? new Chess(fen).move({ from: uci[1].toLowerCase(), to: uci[2].toLowerCase(), promotion: uci[3]?.toLowerCase() }) : new Chess(fen).move(text);
    return m.san;
  } catch {
    return null;
  }
}

/** Asks a harness for its move in one position. Throws on API errors, so the position stays unanswered. */
export async function askPosition(
  pos: Position,
  config: HarnessConfig,
  settings: { model: string; reasoningEffort?: ReasoningEffort },
  llm: LlmClient,
  signal: AbortSignal,
): Promise<Omit<PositionRecord, "drop">> {
  const chess = new Chess();
  for (const m of pos.history) chess.move(m);
  const agent = createHarnessAgent(config, settings, { llm, waitForHumanMove: () => Promise.reject(new Error("No human here.")) });
  const start = Date.now();
  const log: AgentResult["log"] = [];
  const attempts: { move: string; error: string }[] = [];
  let move: string | null = null;
  while (move === null && attempts.length < MAX_ATTEMPTS) {
    const res = await agent.nextMove({
      history: [...pos.history],
      fen: chess.fen(),
      legalMoves: chess.moves(),
      myColor: chess.turn(),
      previousAttempts: [...attempts],
      signal,
    });
    if (signal.aborted) throw new Error("stopped");
    log.push(...res.log);
    move = legal(chess.fen(), res.move ?? "");
    if (move === null) attempts.push({ move: res.move ?? "", error: res.move?.trim() ? `${res.move} is not a legal move in this position` : (res.noMoveReason ?? "empty response, no move given") });
  }
  const replies = log.flatMap((e) => (e.kind === "response" ? [e] : []));
  const stopped = replies.filter((r) => r.stopped).length;
  const warned = log.filter((e) => e.kind === "moveCheck").length;
  return {
    id: pos.id,
    kind: pos.kind,
    move,
    requests: replies.length,
    completionTokens: replies.reduce((n, r) => n + (r.usage?.completionTokens ?? 0), 0),
    reasoningChars: replies.reduce((n, r) => n + (r.reasoning?.length ?? 0), 0),
    ...(log.some((e) => e.kind === "note" && /random legal move/.test(e.text)) ? { random: true as const } : {}),
    ...(stopped ? { stopped } : {}),
    ...(warned ? { warned } : {}),
    ms: Date.now() - start,
  };
}

/** Exact two-sided McNemar test: how likely a split this uneven is if the two harnesses are equally good. */
export function mcnemar(onlyA: number, onlyB: number): number {
  const n = onlyA + onlyB;
  if (n === 0) return 1;
  let term = 0.5 ** n;
  let tail = 0;
  for (let k = 0; k <= Math.min(onlyA, onlyB); k++) {
    tail += term;
    term = (term * (n - k)) / (k + 1);
  }
  return Math.min(1, 2 * tail);
}

/** A small seeded generator, so sets and reports come out the same every time. */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 95% range for the mean of `xs`, by resampling. */
export function meanRange(xs: number[], seed = 1, rounds = 4000): [number, number] {
  if (!xs.length) return [0, 0];
  const r = random(seed);
  const means = Array.from({ length: rounds }, () => {
    let sum = 0;
    for (let i = 0; i < xs.length; i++) sum += xs[Math.floor(r() * xs.length)];
    return sum / xs.length;
  }).sort((a, b) => a - b);
  return [means[Math.floor(rounds * 0.025)], means[Math.floor(rounds * 0.975)]];
}

export interface Comparison {
  /** Positions both harnesses answered. */
  n: number;
  badA: number;
  badB: number;
  onlyA: number;
  onlyB: number;
  p: number;
  lossA: number;
  lossB: number;
  /** 95% range of (B's loss - A's loss) per position; below 0 means B loses less. */
  range: [number, number];
}

/** Compares two runs on the positions both answered. */
export function compare(a: PositionRecord[], b: PositionRecord[], kind?: PositionKind): Comparison {
  const byId = new Map(b.map((r) => [r.id, r]));
  const pairs = a.filter((r) => byId.has(r.id) && (!kind || r.kind === kind)).map((r) => [r, byId.get(r.id)!] as const);
  const bad = (r: PositionRecord) => r.drop >= BAD_DROP;
  const mean = (xs: number[]) => (xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : 0);
  const onlyA = pairs.filter(([x, y]) => bad(x) && !bad(y)).length;
  const onlyB = pairs.filter(([x, y]) => !bad(x) && bad(y)).length;
  return {
    n: pairs.length,
    badA: pairs.filter(([x]) => bad(x)).length,
    badB: pairs.filter(([, y]) => bad(y)).length,
    onlyA,
    onlyB,
    p: mcnemar(onlyA, onlyB),
    lossA: mean(pairs.map(([x]) => x.drop)),
    lossB: mean(pairs.map(([, y]) => y.drop)),
    range: meanRange(pairs.map(([x, y]) => y.drop - x.drop)),
  };
}

const pct = (n: number, of: number) => (of ? `${((100 * n) / of).toFixed(1)}%` : "-");

/**
 * The report's text: each run's progress, then every other run against the first. `total` is the
 * size of the whole set. Scores stay hidden until both runs have answered all of it, so a run
 * can't be judged early or stopped when it happens to look good.
 */
export function report(runs: { name: string; records: PositionRecord[] }[], total: number): string {
  const out: string[] = [];
  for (const { name, records } of runs) {
    const sum = (f: (r: PositionRecord) => number) => records.reduce((n, r) => n + f(r), 0);
    const bad = records.filter((r) => r.drop >= BAD_DROP).length;
    out.push(
      `${name}: ${records.length} of ${total} positions` +
        (records.length >= total ? `, ${bad} bad moves (${pct(bad, records.length)})` : "") +
        `, ${sum((r) => r.stopped ?? 0)} stopped replies, ${sum((r) => (r.random || r.move === null ? 1 : 0))} random or missing moves, ` +
        `${sum((r) => r.warned ?? 0)} move-check warnings, ${records.length ? (sum((r) => r.requests) / records.length).toFixed(2) : "0"} requests a move`,
    );
  }
  const [base, ...others] = runs;
  for (const other of others) {
    const all = compare(base.records, other.records);
    out.push("");
    if (all.n < total) {
      out.push(`${other.name} against ${base.name}: no scores yet (${all.n} of ${total} positions answered by both).`);
      continue;
    }
    out.push(`${other.name} against ${base.name}:`);
    for (const kind of [undefined, "random", "human-error"] as const) {
      const c = compare(base.records, other.records, kind);
      out.push(
        `  ${(kind ?? "all").padEnd(12)} ${String(c.n).padStart(3)} positions: bad moves ${c.badA} -> ${c.badB} ` +
          `(fixed ${c.onlyA}, new ${c.onlyB}), p = ${c.p.toFixed(3)}; mean loss ${c.lossA.toFixed(1)} -> ${c.lossB.toFixed(1)} ` +
          `(difference 95% range ${c.range[0].toFixed(1)} to ${c.range[1].toFixed(1)})`,
      );
    }
    out.push(
      `  ${
        all.p < 0.05
          ? `A difference in bad moves: ${all.badB < all.badA ? other.name : base.name} is better here.`
          : "No difference in bad moves shown. That isn't proof they're equal."
      }`,
    );
  }
  return out.join("\n");
}
