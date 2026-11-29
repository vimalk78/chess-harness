// Structured replies: instead of free text ending in "MOVE: <san>", the model answers with a JSON
// object whose shape is enforced by the provider (OpenRouter's response_format with a JSON
// schema). The fields make it say, every move, what it thinks its opponent threatens, which
// moves it considered and why it chose one, and they can be read and counted afterwards. The
// move fields are limited to the legal moves, so the reply can't name an illegal move.

export interface StructuredCandidate {
  move: string;
  idea: string;
  opponent_best_reply: string;
  verdict: string;
}

export interface StructuredReply {
  threats: string;
  opponent_best_move: { move: string; why: string };
  candidates: StructuredCandidate[];
  choice: string;
  notes?: string;
  move: string;
}

/**
 * The reply format as an example object, added to the prompt for every model: models whose
 * providers can't enforce the schema rely on it, and the others get the same instructions.
 */
export function replyTemplate(withNotes: boolean): string {
  const example = {
    threats: "…",
    opponent_best_move: { move: "<SAN>", why: "…" },
    candidates: [{ move: "<one of your legal moves>", idea: "…", opponent_best_reply: "<SAN>: …", verdict: "…" }],
    choice: "…",
    ...(withNotes ? { notes: "…" } : {}),
    move: "<one of your legal moves>",
  };
  return `Reply with only a JSON object, no other text, in this form (candidates: up to three):\n${JSON.stringify(example)}`;
}

/** What the log says when the format couldn't be enforced as a schema. */
export function enforcementNote(level: "json_object" | "prompt"): string {
  return level === "json_object"
    ? "JSON mode only: this model's providers don't support JSON schemas, so the fields and legal moves weren't enforced."
    : "JSON asked for in the prompt only: this model's providers don't support structured outputs.";
}

/** The name OpenRouter passes on to the provider with the schema. */
export const SCHEMA_NAME = "chess_move";

/** Notes limits from this up get the long-notes description (the default limit is 800). */
const LONG_NOTES_FROM = 1200;

/**
 * The JSON schema for this turn: strict (every field required, nothing extra), moves limited to `legalMoves`.
 * `notesMaxChars`: the harness's notes limit when it keeps notes (undefined: no notes field).
 * Harnesses with a generous limit are asked for fuller notes; the rest keep the short wording.
 */
export function replySchema(legalMoves: string[], notesMaxChars?: number): Record<string, unknown> {
  const withNotes = notesMaxChars !== undefined;
  const legal = { type: "string", enum: legalMoves };
  const text = (description: string) => ({ type: "string", description });
  const properties: Record<string, unknown> = {
    threats: text("What your opponent threatens right now: pieces of yours attacked, checks, mate threats. One or two sentences."),
    opponent_best_move: {
      type: "object",
      description:
        "Your opponent's most dangerous move if it were their turn now. Not only checks and captures: also quiet moves that attack two things, open a line or pin a piece.",
      properties: { move: text("The move, in SAN."), why: text("What it would do, in one sentence.") },
      required: ["move", "why"],
      additionalProperties: false,
    },
    candidates: {
      type: "array",
      description: "Up to three moves you considered, the chosen one included.",
      items: {
        type: "object",
        properties: {
          move: legal,
          idea: text("What the move is for, in a few words."),
          opponent_best_reply: text("Your opponent's best reply to it, in SAN, with what it does."),
          verdict: text("What you get after that reply: good, equal or bad for you, and why, in a few words."),
        },
        required: ["move", "idea", "opponent_best_reply", "verdict"],
        additionalProperties: false,
      },
    },
    choice: text("Why you chose your move over the others, in one sentence."),
    ...(withNotes
      ? {
          notes: text(
            notesMaxChars >= LONG_NOTES_FROM
              ? `Notes for your next move, up to about ${Math.round((notesMaxChars * 0.75) / 100) * 100} characters: your plan, your opponent's plan, tactics to watch, ideas you rejected and why, and the pawn structure.`
              : "Notes for your next move: your plan, the pawn break you are preparing, threats against you to watch. A few short lines.",
          ),
        }
      : {}),
    move: legal,
  };
  return { type: "object", properties, required: Object.keys(properties), additionalProperties: false };
}

/**
 * Reads a structured reply. Providers sometimes wrap the JSON in a code fence or add text around
 * it, so the outermost {...} is tried too. Returns null unless there is an object with a move.
 */
export function parseStructuredReply(text: string): StructuredReply | null {
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  let data = tryParse(trimmed);
  if (!data) {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) data = tryParse(trimmed.slice(start, end + 1));
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const o = data as Record<string, unknown>;
  if (typeof o.move !== "string" || !o.move.trim()) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const best = o.opponent_best_move && typeof o.opponent_best_move === "object" ? (o.opponent_best_move as Record<string, unknown>) : {};
  const candidates = Array.isArray(o.candidates)
    ? o.candidates
        .filter((c): c is Record<string, unknown> => !!c && typeof c === "object")
        .map((c) => ({ move: str(c.move), idea: str(c.idea), opponent_best_reply: str(c.opponent_best_reply), verdict: str(c.verdict) }))
    : [];
  return {
    threats: str(o.threats),
    opponent_best_move: { move: str(best.move), why: str(best.why) },
    candidates,
    choice: str(o.choice),
    ...(typeof o.notes === "string" ? { notes: o.notes } : {}),
    move: o.move.trim(),
  };
}

/** The reply as indented JSON for the log and transcript, or the text unchanged if it isn't JSON. */
export function prettyReply(text: string): string {
  const t = text.trim();
  if (!t.startsWith("{")) return text;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return text;
  }
}

/** A structured reply trimmed for a results file: each text at most `max` characters, at most 3 candidates. */
export function clipStructured(r: StructuredReply, max = 300): StructuredReply {
  const c = (s: string) => (s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s);
  return {
    threats: c(r.threats),
    opponent_best_move: { move: c(r.opponent_best_move.move), why: c(r.opponent_best_move.why) },
    candidates: r.candidates.slice(0, 3).map((x) => ({ move: c(x.move), idea: c(x.idea), opponent_best_reply: c(x.opponent_best_reply), verdict: c(x.verdict) })),
    choice: c(r.choice),
    ...(r.notes !== undefined ? { notes: c(r.notes) } : {}),
    move: c(r.move),
  };
}
