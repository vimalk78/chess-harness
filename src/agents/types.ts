import type { CutOff } from "../llm/loopGuard";
export type Color = "w" | "b";

export interface GameView {
  /** SAN moves from the start, e.g. ["e4", "e5", "Nf3"] */
  history: string[];
  /** Current position */
  fen: string;
  /** Legal moves in SAN */
  legalMoves: string[];
  myColor: Color;
  /** Moves rejected by the referee earlier in this same turn; empty on first try */
  previousAttempts: { move: string; error: string }[];
  /** This side's own notes from its previous move (see the "notes" log entry); never the opponent's. */
  myNotes?: string;
  /** Fires on pause/stop; agents must pass it to fetch */
  signal: AbortSignal;
  /** Live model output for the UI. Send { start: true } before each model call. */
  onStream?: (delta: StreamDelta) => void;
}

export interface StreamDelta {
  start?: boolean;
  content?: string;
  reasoning?: string;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  costUsd?: number;
}

export type LogEntry =
  | { kind: "prompt"; text: string }
  /** stopped: why the app cut the reply off (a loop, or far too long); see llm/loopGuard.ts. */
  | { kind: "response"; text: string; usage?: Usage; reasoning?: string; stopped?: string }
  | { kind: "note"; text: string }
  /** Notes the agent keeps for its next move. The referee hands the latest back as GameView.myNotes. */
  | { kind: "notes"; text: string }
  /** Analysis board results sent back to the model (each one is followed by another model call). */
  | { kind: "analysis"; text: string }
  /** The harness's move check flagged `move` and told the model (text); one more call follows. */
  | { kind: "moveCheck"; move: string; text: string };

export interface AgentResult {
  /** SAN or UCI */
  move: string;
  log: LogEntry[];
  /** Why there is no move, when `move` is empty; the referee shows it instead of "empty response". */
  noMoveReason?: string;
}

export interface Agent {
  nextMove(game: GameView): Promise<AgentResult>;
}

export type ReasoningEffort = "low" | "medium" | "high";

export interface AgentSettings {
  model: string;
  reasoningEffort?: ReasoningEffort;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmClient {
  chat(req: {
    model: string;
    messages: ChatMessage[];
    reasoningEffort?: ReasoningEffort;
    /** Ask for a JSON reply in this shape (OpenRouter's response_format, strict). */
    responseFormat?: { name: string; schema: Record<string, unknown> };
    signal: AbortSignal;
    /** Called with each streamed piece of reply or reasoning text. */
    onDelta?: (delta: { content?: string; reasoning?: string }) => void;
  }): Promise<ChatResult>;
}

export interface ChatResult {
  text: string;
  usage?: Usage;
  reasoning?: string;
  /** Set when the client stopped the reply early (it was looping, or far too long). */
  cutOff?: CutOff;
  /** Set when the provider ended the reply at its length limit (finish_reason "length"). */
  hitTokenLimit?: boolean;
  /** For a JSON reply: how the format was enforced (see JsonEnforcement). */
  jsonEnforcement?: JsonEnforcement;
}

/**
 * How a JSON reply is enforced, strongest first: a strict JSON schema (structured outputs), JSON
 * mode (any JSON object), or only the instructions in the prompt. The client uses the strongest
 * one the model's providers accept.
 */
export type JsonEnforcement = "schema" | "json_object" | "prompt";

export interface AgentDeps {
  llm: LlmClient;
  /** Used only by the Human agent */
  waitForHumanMove: (game: GameView) => Promise<string>;
}

export interface AgentDefinition {
  id: string;
  label: string;
  /** One line shown under the dropdown */
  description: string;
  /** false for Human */
  needsModel: boolean;
  create(settings: AgentSettings, deps: AgentDeps): Agent;
}
