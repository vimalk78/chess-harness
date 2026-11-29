import { Chess } from "chess.js";
import { useEffect, useRef, useState } from "react";
import { ENGINE_NAME, watcherEngine } from "../agents/engine";
import { sanToUci } from "../engine/uci";
import { describeLiveEval, LIVE_EVAL_DEPTH, type LiveEval } from "../game/liveEval";

/**
 * Scores each new position with the watcher engine. `paused` while an engine side is thinking:
 * the two would share the CPU, and the engine side would search less in its fixed time.
 */
function useLiveEval(history: string[], fen: string, enabled: boolean, paused: boolean) {
  const [evals, setEvals] = useState<Record<string, LiveEval>>({});
  const [latest, setLatest] = useState<string | null>(null);
  const lastSearched = useRef<string | null>(null);
  const key = history.join(" ");
  const known = key in evals;

  useEffect(() => {
    if (!enabled || paused || known || new Chess(fen).isGameOver()) return;
    const prev = lastSearched.current;
    lastSearched.current = key;
    const ctrl = new AbortController();
    watcherEngine()
      .search({
        moves: sanToUci(history),
        options: { UCI_LimitStrength: false },
        depth: LIVE_EVAL_DEPTH,
        // Keep the hash while the game goes on; start afresh for another game.
        newGame: prev === null || !(key === prev || key.startsWith(prev ? prev + " " : "")),
        signal: ctrl.signal,
      })
      .then((res) => {
        setEvals((e) => ({ ...e, [key]: describeLiveEval(res, fen) }));
        setLatest(key);
      })
      .catch(() => undefined); // aborted (a new move came in) or the engine failed: show nothing new
    return () => ctrl.abort();
  }, [key, history, fen, enabled, paused, known]);

  const current = evals[key];
  return { current, shown: current ?? (latest !== null ? evals[latest] : undefined) };
}

interface Props {
  history: string[];
  fen: string;
  enabled: boolean;
  onToggle: (on: boolean) => void;
  /** An engine side is thinking. */
  paused: boolean;
  /** A game has started (or been loaded): before that the board is just the starting position. */
  started: boolean;
}

export function LiveEvalPanel({ history, fen, enabled, onToggle, paused, started }: Props) {
  const { current, shown } = useLiveEval(history, fen, enabled && started, paused);
  const over = new Chess(fen).isGameOver();
  const stale = !current && !!shown;

  let status = "";
  if (over) status = "Game over.";
  else if (!current && paused) status = "Waits while Stockfish plays.";
  else if (!current) status = "Evaluating…";

  return (
    <section className="live-eval" aria-label="Live evaluation">
      <div className="live-eval-line">
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} /> Live evaluation
        </label>
        {enabled && !started && <span className="hint">Starts with the game.</span>}
        {enabled && started && shown && !over && (
          <span className={stale ? "stale" : ""}>
            <strong>{shown.text}</strong> · White's chances {shown.whitePct}%{shown.best ? ` · best ${shown.best}` : ""}
          </span>
        )}
        {enabled && started && status && <span className="hint">{status}</span>}
      </div>
      {enabled && started && (
        <>
          <div className="eval-bar" role="img" aria-label={shown ? `White's chances ${shown.whitePct}%` : "No evaluation yet"}>
            <div className="eval-white" style={{ width: `${shown && !over ? shown.whitePct : 50}%` }} />
          </div>
          <p className="hint">
            {ENGINE_NAME} at full strength, depth {LIVE_EVAL_DEPTH}, for you only: no agent sees it. Chances use the review's
            formula, not Stockfish's own win/draw/loss figure.
          </p>
        </>
      )}
    </section>
  );
}
