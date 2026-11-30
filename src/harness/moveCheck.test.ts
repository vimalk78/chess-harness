import { describe, expect, it } from "vitest";
import { checkMove, describeProblem, moveCheckPrompt } from "./moveCheck";

// Positions from the 6-game batch of Planner + structured (particle-1) vs Stockfish 1600, 2026-11-29.
const QC4 = "rnbqkb1r/ppp1n1pp/8/3P1p2/4p3/2N2N2/PPPPQPPP/R1B1KB1R w KQkq - 2 6";
const NF4 = "r4rk1/pp4pp/3b4/nP1n1pP1/P2Rp3/B1p1P3/2P1QPBq/RN3K2 b - - 1 22";
const QXF3 = "r4rk1/pp1b2pp/2n5/2pq1p2/8/1P1pPNP1/PR3P1P/3QRBK1 b - - 0 22";
const QUEEN_TRADE = "r1b1kb1r/1p2qpp1/1npQ3p/4P3/p4B2/1B3N2/PPP2PPP/2KR3R w kq - 0 15";
const PROMOTION = "6k1/p1r1n1p1/8/1p1b2Q1/1P2pP2/P5PB/2p4P/4R1K1 b - - 1 47";
const ALLOWS_MATE = "r1b1k2r/1p2bpp1/2p4p/3nP3/8/1P2BN2/1PP2PPP/2KR3R w kq - 1 18";

describe("move check", () => {
  it("flags a move that leaves a piece to be taken by a cheaper one (6.Qc4?? exf3)", () => {
    const p = checkMove(QC4, "Qc4");
    expect(p).toMatchObject({ kind: "material", reply: "exf3", takes: "n", by: "p", canTakeBack: true });
    expect(describeProblem("Qc4", p!)).toBe(
      "after Qc4, your opponent can play exf3, taking your knight with a pawn. You can take back, but that trade still costs you material.",
    );
  });

  it("flags a piece left with nothing to take back (22...Nf4??)", () => {
    const p = checkMove(NF4, "Nf4");
    expect(p).toMatchObject({ kind: "material", canTakeBack: false });
    expect(p && p.kind === "material" && p.net).toBeGreaterThanOrEqual(2);
  });

  it("counts what our own move took (22...Qxf3?? wins a knight, loses the queen)", () => {
    const p = checkMove(QXF3, "Qxf3");
    expect(p).toMatchObject({ kind: "material", reply: "Qxf3", takes: "q", by: "q", canTakeBack: false, ourCapture: "n", net: 6 });
    expect(describeProblem("Qxf3", p!)).toBe("Qxf3 takes a knight, but then your opponent can play Qxf3, taking your queen with a queen. You can't take back.");
  });

  it("leaves even trades and promotions alone", () => {
    expect(checkMove(QUEEN_TRADE, "Qxe7+")).toBeNull();
    expect(checkMove(PROMOTION, "c1=Q")).toBeNull();
  });

  it("flags a move that allows mate in one, and never a move that mates", () => {
    expect(checkMove(ALLOWS_MATE, "Bd2")).toEqual({ kind: "mate", reply: "Ra1#" });
    expect(checkMove("6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1", "Ra8#")).toBeNull();
  });

  it("leaves a quiet, safe move alone", () => {
    expect(checkMove("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "e4")).toBeNull();
  });

  it("words the question for JSON and text replies, without suggesting a move", () => {
    const p = checkMove(QC4, "Qc4")!;
    const json = moveCheckPrompt("Qc4", p, true);
    expect(json).toMatch(/^Move check \(from the rules, not an engine\): After Qc4, your opponent can play exf3/);
    expect(json).toMatch(/Answer with the JSON object again; its "move" can be Qc4 or another legal move\.$/);
    expect(moveCheckPrompt("Qc4", p, false)).toMatch(/End with "MOVE: <san>": Qc4 or another legal move\.$/);
  });
});
