// The live evaluation shown beside the board while a game is played: a full-strength Stockfish
// scores each new position for the person watching. Like the review, it is never shown to an
// agent. This file turns one engine result into what the panel shows.

import { formatEval } from "../agents/engine";
import type { Color } from "../agents/types";
import { uciToSan } from "../engine/uci";
import { winPercent } from "./review";

export const LIVE_EVAL_DEPTH = 12;

export interface LiveEval {
  /** "+1.20 ± White is clearly better", "mate in 3 for Black". */
  text: string;
  /** White's winning chances, 0–100, from the centipawn score (the formula the review uses). */
  whitePct: number;
  /** Stockfish's best move in the position, in SAN. */
  best?: string;
  depth?: number;
}

/** What the panel shows for one search of `fen` (side to move's point of view, as UCI gives it). */
export function describeLiveEval(res: { cp?: number; mate?: number; bestmove?: string; depth?: number }, fen: string): LiveEval {
  const toMove = fen.split(" ")[1] as Color;
  const flip = toMove === "w" ? 1 : -1;
  const whitePct =
    res.mate !== undefined ? (res.mate * flip > 0 ? 100 : 0) : res.cp !== undefined ? winPercent(res.cp * flip) : 50;
  const best = res.bestmove ? uciToSan(fen, [res.bestmove])[0] : undefined;
  return { text: formatEval(res, toMove), whitePct: Math.round(whitePct), ...(best ? { best } : {}), ...(res.depth ? { depth: res.depth } : {}) };
}
