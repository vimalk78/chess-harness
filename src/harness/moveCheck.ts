// The move check: after the model picks a legal move, look at that one move from the rules.
// Can the opponent then mate in one, or take something that costs us material (a piece with
// nothing to take back, or a piece taken by a cheaper one)? If so, the harness tells the model
// once, in words, and lets it keep the move or choose another.
//
// Borderline, like {{attacked_landings}}: it looks at the opponent's replies to the chosen move
// and at our legal recaptures (two half-moves), and uses the standard piece values (pawn 1,
// knight and bishop 3, rook 5, queen 9) only to decide whether to warn. It never searches other
// moves, never suggests one, and never evaluates the position.

import { Chess, type PieceSymbol } from "chess.js";
import { NAME } from "./contextBlocks";

export const PIECE_VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Warn when the opponent's best capture costs us this much more than our move took (a minor piece for a pawn and up). */
const MIN_NET_LOSS = 2;

export type MoveProblem =
  | { kind: "mate"; reply: string }
  | {
      kind: "material";
      reply: string;
      /** What the reply takes, and with what. */
      takes: PieceSymbol;
      by: PieceSymbol;
      /** We have a legal move back onto that square. */
      canTakeBack: boolean;
      /** What our own move took (or gained by promoting), if anything. */
      ourCapture?: PieceSymbol;
      /** Points lost, net of our move's capture (for tests and logs; never shown to the model). */
      net: number;
    };

/**
 * The problem with playing `san` in `fen`, or null. Assumes `san` is legal. A move that mates
 * has no problem. Mate in one beats material.
 */
export function checkMove(fen: string, san: string): MoveProblem | null {
  const chess = new Chess(fen);
  const ours = chess.move(san);
  if (chess.isCheckmate()) return null;
  const gain = (ours.captured ? PIECE_VALUES[ours.captured] : 0) + (ours.promotion ? PIECE_VALUES[ours.promotion] - 1 : 0);
  let worst: Extract<MoveProblem, { kind: "material" }> | null = null;
  for (const reply of chess.moves({ verbose: true })) {
    chess.move(reply);
    if (chess.isCheckmate()) return { kind: "mate", reply: reply.san };
    if (reply.captured) {
      const canTakeBack = chess.moves({ verbose: true }).some((m) => m.to === reply.to);
      const loss = canTakeBack ? Math.max(0, PIECE_VALUES[reply.captured] - PIECE_VALUES[reply.piece]) : PIECE_VALUES[reply.captured];
      if (!worst || loss - gain > worst.net) {
        worst = {
          kind: "material",
          reply: reply.san,
          takes: reply.captured,
          by: reply.piece,
          canTakeBack,
          ...(ours.captured ? { ourCapture: ours.captured } : {}),
          net: loss - gain,
        };
      }
    }
    chess.undo();
  }
  return worst && worst.net >= MIN_NET_LOSS ? worst : null;
}

/** The facts, in words, as the model is told them. */
export function describeProblem(san: string, p: MoveProblem): string {
  if (p.kind === "mate") return `after ${san}, your opponent can play ${p.reply}, which is checkmate.`;
  const took = p.ourCapture ? `${san} takes a ${NAME[p.ourCapture]}, but then` : `after ${san},`;
  const what = p.by === "k" ? `your ${NAME[p.takes]} with the king` : `your ${NAME[p.takes]} with a ${NAME[p.by]}`;
  const back = p.canTakeBack ? "You can take back, but that trade still costs you material." : "You can't take back.";
  return `${took} your opponent can play ${p.reply}, taking ${what}. ${back}`;
}

/** The message the harness sends back (once per move) when the chosen move has a problem. */
export function moveCheckPrompt(san: string, p: MoveProblem, json: boolean): string {
  const facts = describeProblem(san, p);
  const how = json ? `Answer with the JSON object again; its "move" can be ${san} or another legal move.` : `End with "MOVE: <san>": ${san} or another legal move.`;
  return `Move check (from the rules, not an engine): ${facts[0].toUpperCase()}${facts.slice(1)} Play ${san} anyway if you have worked out that it gains more than it loses, or choose another move. ${how}`;
}
