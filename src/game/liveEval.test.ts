import { describe, expect, it } from "vitest";
import { describeLiveEval } from "./liveEval";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

describe("describeLiveEval", () => {
  it("reports White's side whoever is to move", () => {
    const w = describeLiveEval({ cp: 120, bestmove: "e2e4", depth: 12 }, START);
    expect(w.text).toBe("+1.20 ± White is clearly better");
    expect(w.whitePct).toBe(61);
    expect(w.best).toBe("e4");
    expect(w.depth).toBe(12);
    // Black to move and Black's score is +1.20: White is worse.
    const b = describeLiveEval({ cp: 120, bestmove: "e7e5" }, AFTER_E4);
    expect(b.text).toBe("−1.20 ∓ Black is clearly better");
    expect(b.whitePct).toBe(39);
    expect(b.best).toBe("e5");
  });

  it("mates are 100% or 0%", () => {
    expect(describeLiveEval({ mate: 3 }, AFTER_E4)).toMatchObject({ text: "mate in 3 for Black", whitePct: 0 });
    expect(describeLiveEval({ mate: -2 }, AFTER_E4)).toMatchObject({ text: "mate in 2 for White", whitePct: 100 });
  });
});
