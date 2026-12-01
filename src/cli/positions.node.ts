// The position test's command line: asks harnesses for one move in each position of a set, writes
// every answer to position-runs/ as it comes (so a run can be stopped and resumed), and reports
// how the harnesses compare. Run it with `npm run positions`.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { harnessConfigFor } from "../agents/registry";
import type { ReasoningEffort } from "../agents/types";
import type { HarnessConfig } from "../harness/config";
import { fetchFreeQuota } from "../llm/models";
import { isFreeModel, OpenRouterClient } from "../llm/openrouter";
import { fmtTime, startEngine } from "./engine.node";
import { askPosition, BAD_DROP, chanceOf, configKey, dropOf, report, type PositionRecord, type PositionSet } from "./positions";

const USAGE = `Compares harnesses on a fixed set of positions from human games, judged by Stockfish.

  npm run positions -- --harness <id>[,<id>…] --model <model id> [options]
  npm run positions -- --harness <id>[,<id>…] --model <model id> --report

The first harness is the baseline; the others are compared with it.

Options:
  --set dev|final         which positions (default dev). Try ideas on dev. Use final once, to confirm one.
  --effort <level>        reasoning effort (minimal, low, medium, high)
  --limit <n>             stop after the first n positions of the set (a smoke test: no scores are shown)
  --parallel <n>          positions asked at the same time (default 1)
  --min-free <n>          stop with fewer free-model requests left today (default 20)
  --report                only print the report of what has been answered so far

The measure, fixed before any run: bad moves (${BAD_DROP}+ points of winning chance given away), compared
position by position. Answers go to position-runs/; run the same command again to continue.
The OpenRouter key comes from the OPENROUTER_API_KEY environment variable. Ctrl-C stops after
the positions being answered; a second Ctrl-C stops now.`;

const EFFORTS = ["minimal", "low", "medium", "high"];
const MAX_ERRORS = 6;
const RETRY_MS = 60_000;

export async function main(argv: string[], root: string): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        harness: { type: "string" },
        model: { type: "string" },
        set: { type: "string", default: "dev" },
        effort: { type: "string" },
        limit: { type: "string" },
        parallel: { type: "string", default: "1" },
        "min-free": { type: "string", default: "20" },
        report: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }).values;
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\n\n${USAGE}`);
    return 2;
  }
  if (args.help || !args.harness || !args.model) {
    console.log(USAGE);
    return args.help ? 0 : 2;
  }
  const fail = (message: string) => (console.error(message), 2);
  const parallel = Number(args.parallel);
  const minFree = Number(args["min-free"]);
  const limit = args.limit === undefined ? Infinity : Number(args.limit);
  if (!Number.isInteger(parallel) || parallel < 1 || !Number.isInteger(minFree) || minFree < 0 || !(limit >= 1)) return fail("--parallel and --limit must be at least 1, --min-free 0 or more.");
  if (args.effort && !EFFORTS.includes(args.effort)) return fail(`--effort must be one of ${EFFORTS.join(", ")}.`);
  if (args.set !== "dev" && args.set !== "final") return fail("--set must be dev or final.");

  const set = JSON.parse(readFileSync(join(root, "positions", `${args.set}.json`), "utf8")) as PositionSet;
  const positions = set.positions.slice(0, limit);
  const model = args.model;
  const effort = (args.effort ?? "") as ReasoningEffort | "";
  const ids = [...new Set(args.harness.split(",").map((s) => s.trim()).filter(Boolean))];
  const dir = join(root, "position-runs", args.set);
  mkdirSync(dir, { recursive: true });
  const runs: { id: string; config: HarnessConfig; file: string; records: Map<string, PositionRecord> }[] = [];
  for (const id of ids) {
    const config = harnessConfigFor(id);
    if (!config || id.startsWith("custom:")) return fail(`${id}: not a preset or community harness.`);
    const file = join(dir, `${`${id}--${model}${effort ? `--${effort}` : ""}`.replace(/[^a-zA-Z0-9.-]+/g, "_")}--${configKey(config)}.jsonl`);
    const records = new Map<string, PositionRecord>();
    if (existsSync(file))
      for (const line of readFileSync(file, "utf8").split("\n"))
        if (line.trim()) {
          const r = JSON.parse(line) as PositionRecord;
          records.set(r.id, r);
        }
    runs.push({ id, config, file, records });
  }
  const print = () => console.log("\n" + report(runs.map((r) => ({ name: r.id, records: [...r.records.values()] })), set.positions.length));
  if (args.report) {
    print();
    return 0;
  }

  const key = process.env.OPENROUTER_API_KEY?.trim() ?? "";
  if (!key) return fail("Set OPENROUTER_API_KEY to your OpenRouter key.");
  const llm = new OpenRouterClient(() => key, undefined, {
    onWait: (w) => w && console.log(`  … waiting ${fmtTime(w.waitMs)} for ${w.model}: ${w.reason}`),
  });
  // Position by position, every harness in turn, so they get the same conditions and an early stop
  // leaves them equally far.
  const jobs = positions.flatMap((pos) => runs.filter((r) => !r.records.has(pos.id)).map((run) => ({ pos, run })));
  console.log(`${args.set}: ${positions.length} positions, ${runs.length} harness${runs.length === 1 ? "" : "es"}; ${jobs.length} moves to ask for, ${parallel} at a time.`);

  let stopping = false;
  let failed = false;
  const ctrl = new AbortController();
  const onSigint = () => {
    if (stopping) {
      console.log("\nStopping now.");
      ctrl.abort();
    } else {
      stopping = true;
      console.log("\nFinishing the positions being answered. Ctrl-C again to stop now.");
    }
  };
  process.on("SIGINT", onSigint);
  const { engine, quit } = startEngine();
  const started = Date.now();
  let next = 0;
  let done = 0;
  let errors = 0;
  const pause = () =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, RETRY_MS);
      ctrl.signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });

  const worker = async () => {
    while (!stopping && next < jobs.length) {
      const { pos, run } = jobs[next++];
      if (isFreeModel(model) && minFree > 0) {
        const q = await fetchFreeQuota(key).catch(() => null);
        if (q && q.remaining < minFree) {
          if (!stopping) console.log(`Only ${q.remaining} free-model requests left today (--min-free ${minFree}); stopping. Run the same command tomorrow to continue.`);
          stopping = true;
          return;
        }
      }
      for (;;) {
        try {
          const asked = await askPosition(pos, run.config, { model, reasoningEffort: effort || undefined }, llm, ctrl.signal);
          const drop = asked.move === null ? Math.round(chanceOf(pos.before) * 10) / 10 : await dropOf(pos, asked.move, engine, set.depth);
          const record: PositionRecord = { ...asked, drop };
          appendFileSync(run.file, JSON.stringify(record) + "\n");
          run.records.set(pos.id, record);
          errors = 0;
          done++;
          console.log(`[${done}/${jobs.length}] ${pos.id} ${run.id}: answered in ${fmtTime(asked.ms)} (${fmtTime(((Date.now() - started) / done) * (jobs.length - done))} left)`);
          break;
        } catch (e) {
          if (ctrl.signal.aborted) return;
          errors++;
          console.log(`API error on ${pos.id} (${run.id}): ${e instanceof Error ? e.message : e}`);
          if (errors >= MAX_ERRORS) {
            console.log(`${MAX_ERRORS} errors in a row; stopping. Run the same command again to continue.`);
            failed = stopping = true;
          }
          if (stopping) return;
          await pause();
        }
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  process.off("SIGINT", onSigint);
  quit();
  print();
  return failed ? 1 : 0;
}
