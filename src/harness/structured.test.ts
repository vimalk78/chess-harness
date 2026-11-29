import { describe, expect, it } from "vitest";
import { clipStructured, parseStructuredReply, prettyReply, replySchema } from "./structured";

const reply = {
  threats: "Rd3 threatens Rh3#",
  opponent_best_move: { move: "Rh3#", why: "mates" },
  candidates: [{ move: "Qxd3", idea: "remove the rook", opponent_best_reply: "Qxd3", verdict: "still winning" }],
  choice: "stops the mate",
  notes: "trade queens",
  move: "Qxd3",
};

describe("structured replies", () => {
  it("builds a strict schema with the moves limited to the legal ones", () => {
    const s = replySchema(["e4", "d4"], 800) as { required: string[]; additionalProperties: boolean; properties: Record<string, any> };
    expect(s.required).toEqual(["threats", "opponent_best_move", "candidates", "choice", "notes", "move"]);
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.move).toEqual({ type: "string", enum: ["e4", "d4"] });
    expect(s.properties.candidates.items.properties.move.enum).toEqual(["e4", "d4"]);
    expect(s.properties.candidates.items.additionalProperties).toBe(false);
    expect(replySchema(["e4"]).required).not.toContain("notes");
    expect(s.properties.notes.description).toMatch(/A few short lines\.$/);
    const long = replySchema(["e4"], 2000) as { properties: Record<string, { description: string }> };
    expect(long.properties.notes.description).toMatch(/^Notes for your next move, up to about 1500 characters: your plan, your opponent's plan/);
  });

  it("reads plain, fenced and wrapped JSON, and refuses replies without a move", () => {
    const text = JSON.stringify(reply);
    expect(parseStructuredReply(text)).toEqual(reply);
    expect(parseStructuredReply("```json\n" + text + "\n```")).toEqual(reply);
    expect(parseStructuredReply("Here you go: " + text + " Good luck.")?.move).toBe("Qxd3");
    expect(parseStructuredReply(JSON.stringify({ ...reply, move: "" }))).toBeNull();
    expect(parseStructuredReply("MOVE: e4")).toBeNull();
    expect(parseStructuredReply("[1,2]")).toBeNull();
  });

  it("fills missing fields with empty text rather than failing", () => {
    expect(parseStructuredReply('{"move":"e4"}')).toEqual({ threats: "", opponent_best_move: { move: "", why: "" }, candidates: [], choice: "", move: "e4" });
  });

  it("indents JSON for display and leaves other text alone", () => {
    expect(prettyReply('{"move":"e4"}')).toBe('{\n  "move": "e4"\n}');
    expect(prettyReply("MOVE: e4")).toBe("MOVE: e4");
    expect(prettyReply("{broken")).toBe("{broken");
  });

  it("trims long texts and extra candidates for result files", () => {
    const long = { ...reply, threats: "x".repeat(500), candidates: Array(5).fill(reply.candidates[0]) };
    const c = clipStructured(long);
    expect(c.threats).toHaveLength(300);
    expect(c.threats.endsWith("…")).toBe(true);
    expect(c.candidates).toHaveLength(3);
  });
});
