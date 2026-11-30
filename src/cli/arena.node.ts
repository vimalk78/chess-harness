// The batch runner's command line: plays a series of games with no browser and writes their
// result files to results/, the way "Submit result…" makes them. Run it with `npm run arena`;
// scripts/arena.mjs loads this file through Vite so it can import the site's code as it is.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Color, ReasoningEffort } from "../agents/types";
import { UciEngine } from "../engine/uci";
import type { GameEvent } from "../game/referee";
import { RESULTS_DIR, validateResultFile } from "../game/resultFile";
import type { SavedGame, SideConfig } from "../game/savedGame";
import { LIBRARY } from "../harness/presets";
import { fetchFreeQuota } from "../llm/models";
import { isFreeModel, OpenRouterClient } from "../llm/openrouter";
import { buildResult, checkAgent, playGame, sideConfig } from "./batch";

const USAGE = `Plays games with no browser and writes their result files to results/.

  npm run arena -- --white <agent> --black <agent> --model <model id> [options]

Agents: a preset id (planner-structured, raw, …), community:<id>, or stockfish:<1320|1600|2000|2400|full>.

Options:
  --model <id>            model for every model side (e.g. particle-ai/particle-1:free)
  --white-model <id>      model for White only; --black-model likewise
  --effort <level>        reasoning effort for the model sides (minimal, low, medium, high)
  --games <n>             games to play (default 1)
  --no-alternate          keep the colours; by default the sides swap colours every other game
  --parallel <n>          games played at the same time (default 1)
  --min-free <n>          don't start a game with fewer free-model requests left today (default 100)
  --name <text>           "submitted by" in the result files
  --out <dir>             where result files go (default results)

The OpenRouter key comes from the OPENROUTER_API_KEY environment variable.
Full game logs (every prompt and reply) go to batch-logs/, to open in the site with "Load game…".
First Ctrl-C: finish the games being played, start no more. Second Ctrl-C: stop now.`;

const EFFORTS = ["minimal", "low", "medium", "high"];

/** The real engine (the lite single-threaded build the site serves), as a child process. */
function startEngine(): { engine: UciEngine; quit: () => void } {
  const path = createRequire(import.meta.url)("stockfish").findEngine("lite-single");
  const child = spawn(process.execPath, [path], { stdio: "pipe" });
  const listeners: ((l: string) => void)[] = [];
  let buf = "";
  child.stdout.on("data", (d: Buffer) => {
    buf += d.toString();
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) listeners.forEach((l) => l(line.trim()));
  });
  return { engine: new UciEngine({ send: (c) => child.stdin.write(c + "\n"), onLine: (l) => listeners.push(l) }), quit: () => child.kill() };
}

const fmtTime = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export async function main(argv: string[], root: string, arenaVersion: string): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        white: { type: "string" },
        black: { type: "string" },
        model: { type: "string" },
        "white-model": { type: "string" },
        "black-model": { type: "string" },
        effort: { type: "string" },
        games: { type: "string", default: "1" },
        "no-alternate": { type: "boolean", default: false },
        parallel: { type: "string", default: "1" },
        "min-free": { type: "string", default: "100" },
        name: { type: "string" },
        out: { type: "string", default: RESULTS_DIR },
        help: { type: "boolean", short: "h", default: false },
      },
    }).values;
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n\n${USAGE}`);
    return 2;
  }
  if (args.help || !args.white || !args.black) {
    console.log(USAGE);
    return args.help ? 0 : 2;
  }
  const games = Number(args.games);
  const parallel = Number(args.parallel);
  const minFree = Number(args["min-free"]);
  if (![games, parallel, minFree].every((n) => Number.isInteger(n) && n >= 0) || games < 1 || parallel < 1) {
    console.error("--games and --parallel must be whole numbers of at least 1, --min-free 0 or more.");
    return 2;
  }
  if (args.effort && !EFFORTS.includes(args.effort)) {
    console.error(`--effort must be one of ${EFFORTS.join(", ")}.`);
    return 2;
  }

  let base: Record<Color, SideConfig>;
  try {
    checkAgent(args.white);
    checkAgent(args.black);
    const effort = (args.effort ?? "") as ReasoningEffort | "";
    base = {
      w: sideConfig(args.white, args["white-model"] ?? args.model ?? "", effort),
      b: sideConfig(args.black, args["black-model"] ?? args.model ?? "", effort),
    };
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return 2;
  }
  for (const s of [base.w, base.b]) {
    if (!s.agentId.startsWith("stockfish:") && !s.model) {
      console.error(`${s.agentId} needs a model: --model, --white-model or --black-model.`);
      return 2;
    }
  }
  const key = process.env.OPENROUTER_API_KEY?.trim() ?? "";
  if ((base.w.model || base.b.model) && !key) {
    console.error("Set OPENROUTER_API_KEY to your OpenRouter key.");
    return 2;
  }
  const usesFree = [base.w, base.b].some((s) => isFreeModel(s.model));

  const outDir = resolve(root, args.out);
  const logDir = join(root, "batch-logs");
  mkdirSync(outDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });

  const llm = new OpenRouterClient(() => key, undefined, {
    onWait: (w) => w && console.log(`  … waiting ${fmtTime(w.waitMs)} for ${w.model}: ${w.reason}`),
  });

  let stopping = false;
  const running = new Set<AbortController>();
  const onSigint = () => {
    if (!stopping) {
      stopping = true;
      console.log("\nFinishing the games being played; no new ones. Ctrl-C again to stop now.");
    } else {
      console.log("\nStopping now.");
      for (const c of running) c.abort();
    }
  };
  process.on("SIGINT", onSigint);

  type Outcome = { label: string; result: string; file?: string };
  const outcomes: Outcome[] = [];
  let next = 0;

  const playOne = async (i: number) => {
    const swap = !args["no-alternate"] && i % 2 === 1;
    const sides = swap ? { w: base.b, b: base.w } : base;
    const tag = `[game ${i + 1}/${games}]`;
    const { engine, quit } = startEngine();
    const ctrl = new AbortController();
    running.add(ctrl);
    let logPath = "";
    let game: SavedGame | null = null;
    let turnStart = Date.now();
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const writeLog = () => game && logPath && writeFileSync(logPath, JSON.stringify({ ...game, savedAt: Date.now() }) + "\n");
    try {
      const onEvent = (e: GameEvent, g: SavedGame) => {
        if (!game) {
          game = g;
          logPath = join(logDir, `${new Date(g.startedAt).toISOString().slice(0, 16).replace(/[:T]/g, "-")}-${slug(g.labels.w)}-vs-${slug(g.labels.b)}.json`);
          console.log(`${tag} ${g.labels.w} vs ${g.labels.b}`);
        }
        if (e.type === "turnStart") turnStart = Date.now();
        if (e.type === "move") {
          const n = e.history.length;
          console.log(`${tag} ${Math.ceil(n / 2)}${e.color === "w" ? "." : "..."} ${e.san}  (${fmtTime(Date.now() - turnStart)})`);
        }
        if (e.type === "log") {
          for (const entry of e.entries) if (entry.kind === "response" && entry.stopped) console.log(`${tag} ${entry.stopped}`);
        }
        if (e.type === "illegalAttempt") console.log(`${tag} rejected ${e.move || "(empty)"}: ${e.error}`);
        if (e.type === "paused" && e.reason === "error") console.log(`${tag} API error, retrying in a minute: ${e.error}`);
        if (e.type === "gameOver") console.log(`${tag} ${e.result} (${e.reason})`);
        // Keep the log on disk as the game goes (at most every few seconds), so nothing is lost on a crash.
        if (!saveTimer) saveTimer = setTimeout(() => ((saveTimer = null), writeLog()), 5000);
      };
      const finished = await playGame({ sides, llm, engine, arenaVersion, onEvent, signal: ctrl.signal });
      game = finished;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = null;
      writeLog();
      const label = `${finished.labels.w} vs ${finished.labels.b}`;
      if (finished.result === null || finished.result === "*") {
        console.log(`${tag} unfinished (${finished.reason ?? "stopped"}); log: ${logPath}`);
        outcomes.push({ label, result: "unfinished" });
        return;
      }
      console.log(`${tag} reviewing with Stockfish…`);
      const built = await buildResult(finished, engine, { arenaVersion, submittedBy: args.name });
      if (!built.ok) {
        console.log(`${tag} no result file: ${built.error}; log: ${logPath}`);
        outcomes.push({ label, result: finished.result });
        return;
      }
      const checked = validateResultFile(JSON.parse(JSON.stringify(built.file)), LIBRARY);
      if (!checked.ok) console.log(`${tag} warning: CI would reject this result (${checked.error})`);
      const file = join(outDir, built.name);
      writeFileSync(file, JSON.stringify(built.file, null, 2) + "\n");
      writeFileSync(file.replace(/\.json$/, ".md"), built.transcript);
      const r = built.file.review;
      console.log(
        `${tag} ${finished.result}, ${finished.reason}. Accuracy White ${r?.white.accuracy ?? "?"}%, Black ${r?.black.accuracy ?? "?"}%. Wrote ${file.startsWith(root) ? relative(root, file) : file}`,
      );
      outcomes.push({ label, result: finished.result, file: built.name });
    } catch (e) {
      console.log(`${tag} failed: ${e instanceof Error ? e.message : e}${logPath ? `; log: ${logPath}` : ""}`);
    } finally {
      if (saveTimer) clearTimeout(saveTimer);
      running.delete(ctrl);
      quit();
    }
  };

  const worker = async () => {
    while (!stopping && next < games) {
      if (usesFree && minFree > 0) {
        const q = await fetchFreeQuota(key).catch(() => null);
        if (q && q.remaining < minFree) {
          console.log(`Only ${q.remaining} free-model requests left today (--min-free ${minFree}); not starting more games.`);
          stopping = true;
          break;
        }
      }
      if (stopping) break;
      const i = next++;
      console.log(`[game ${i + 1}/${games}] starting`);
      await playOne(i);
    }
  };

  console.log(`Playing ${games} game${games === 1 ? "" : "s"}, ${parallel} at a time${args["no-alternate"] ? "" : ", colours alternating"}.`);
  await Promise.all(Array.from({ length: Math.min(parallel, games) }, worker));
  process.off("SIGINT", onSigint);

  console.log("\nSummary:");
  for (const o of outcomes) console.log(`  ${o.result.padEnd(10)} ${o.label}${o.file ? `  (${o.file})` : ""}`);
  if (outcomes.some((o) => o.file)) console.log(`\nResult files are in ${args.out}/. Commit them to add them to the arena's results.`);
  return 0;
}
