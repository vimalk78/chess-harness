// Builds the position sets in positions/ from a Lichess game archive (database.lichess.org, CC0):
//   npm run positions -- make <archive.pgn.zst>   (needs the zstd tool; a plain .pgn works without)
// The same archive always gives the same sets. No harness or model is involved, so the positions
// can't be picked to suit one. One position per game; dev and final come from different games.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename, join } from "node:path";
import { Chess } from "chess.js";
import { sanToUci } from "../engine/uci";
import type { PositionEval } from "../game/review";
import { startEngine } from "./engine.node";
import { BAD_DROP, chanceOf, dropOf, random, type Position, type PositionKind, type PositionSet } from "./positions";

const SEED = 20261201;
const DEPTH = 16;
const PER_KIND = 100;
const MIN_ELO = 1500;
const MIN_SECONDS = 300; // per game, so the moves were thought about
const MIN_PLY = 16; // out of the opening…
const MAX_PLY = 60; // …and before most endings
const MIN_LEGAL = 5;
const UNDECIDED: [number, number] = [20, 80]; // winning chance of the side to move

const tag = (game: string, name: string) => new RegExp(`\\[${name} "([^"]*)"\\]`).exec(game)?.[1] ?? "";

/** The game's moves in SAN, or null if it isn't one to use. */
function movesOf(game: string): string[] | null {
  if (Number(tag(game, "WhiteElo")) < MIN_ELO || Number(tag(game, "BlackElo")) < MIN_ELO) return null;
  if (!(Number(tag(game, "TimeControl").split("+")[0]) >= MIN_SECONDS)) return null;
  const text = game.slice(game.lastIndexOf("]\n") + 2).replace(/\{[^}]*\}/g, " ");
  const sans = text.split(/\s+/).filter((t) => t && !/^\d+\.+$/.test(t) && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)).map((t) => t.replace(/[?!]+$/, ""));
  return sans.length > MIN_PLY + 2 ? sans : null;
}

export async function main(argv: string[], root: string): Promise<number> {
  const archive = argv[1];
  if (!archive) {
    console.error("Usage: npm run positions -- make <lichess archive .pgn.zst>");
    return 2;
  }
  // The zstd tool, not node:zlib: these archives have several frames and Node reads only the first.
  const raw = archive.endsWith(".zst") ? execFileSync("zstd", ["-dc", archive], { maxBuffer: 2 ** 30 }) : readFileSync(archive);
  const text = raw.toString("utf8");
  const games = text.split(/\n\n(?=\[Event )/);
  const rnd = random(SEED);
  for (let i = games.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [games[i], games[j]] = [games[j], games[i]];
  }
  console.log(`${games.length} games in ${basename(archive)}`);

  // The ply is drawn up front for every game, so the outcome doesn't depend on engine timing.
  const queue: { history: string[]; played: string }[] = [];
  for (const g of games) {
    const sans = movesOf(g);
    if (!sans) continue;
    const ply = MIN_PLY + Math.floor(rnd() * (Math.min(MAX_PLY, sans.length - 1) - MIN_PLY));
    queue.push({ history: sans.slice(0, ply), played: sans[ply] });
    if (queue.length >= PER_KIND * 40) break;
  }

  const judged: ({ kind: PositionKind; pos: Omit<Position, "id" | "kind"> } | null)[] = [];
  const sets = ["dev", "final"] as const;
  // Candidates alternate between the kinds' needs: a "random" slot takes any undecided position, a
  // "human-error" slot only one where the human then made a bad move.
  const judge = async (engine: ReturnType<typeof startEngine>["engine"], c: (typeof queue)[number]) => {
    const chess = new Chess();
    try {
      for (const m of c.history) chess.move(m);
    } catch {
      return null;
    }
    if (chess.isGameOver() || chess.moves().length < MIN_LEGAL) return null;
    const r = await engine.search({ moves: sanToUci(c.history), options: { UCI_LimitStrength: false }, depth: DEPTH, newGame: true });
    const before: PositionEval = { ...(r.mate !== undefined ? { mate: r.mate } : { cp: r.cp }), best: r.bestmove };
    const chance = chanceOf(before);
    if (chance < UNDECIDED[0] || chance > UNDECIDED[1]) return null;
    const pos = { history: chess.history(), before };
    const drop = await dropOf({ ...pos, id: "", kind: "random" }, c.played, engine, DEPTH);
    return { kind: (drop >= BAD_DROP ? "human-error" : "random") as PositionKind, pos };
  };

  const need = PER_KIND * sets.length;
  const errors = () => judged.filter((j) => j?.kind === "human-error").length;
  let next = 0;
  // In chunks, so every candidate up to a fixed index is judged however the workers are scheduled.
  // The first `need` usable candidates fill the random slots (errors included, so they really are
  // random); human errors after those fill the rest.
  const CHUNK = 200;
  const engines = Array.from({ length: Math.max(1, Math.min(16, availableParallelism() - 2)) }, startEngine);
  const usable = () => judged.filter(Boolean).length;
  while (next < queue.length) {
    const from = next;
    const to = Math.min(queue.length, from + CHUNK);
    let i = from;
    await Promise.all(
      engines.map(async ({ engine }) => {
        while (i < to) {
          const at = i++;
          judged[at] = await judge(engine, queue[at]);
        }
      }),
    );
    next = to;
    console.log(`${next} candidates judged: ${usable()} undecided, ${errors()} of them human errors`);
    const rest = judged.filter((j) => j !== null).slice(need).filter((j) => j.kind === "human-error").length;
    if (usable() >= need && rest >= need) break;
  }
  for (const e of engines) e.quit();

  const ok = judged.filter((j) => j !== null);
  const randoms = ok.slice(0, need).map((j) => ({ ...j, kind: "random" as const }));
  const hard = ok.slice(need).filter((j) => j.kind === "human-error").slice(0, need);
  if (randoms.length < need || hard.length < need) {
    console.error(`Not enough positions (${randoms.length} random, ${hard.length} human errors; need ${need} of each).`);
    return 1;
  }
  mkdirSync(join(root, "positions"), { recursive: true });
  sets.forEach((name, s) => {
    // The kinds alternate, so a run that stops early still has both.
    const positions: Position[] = [];
    for (let i = 0; i < PER_KIND; i++)
      for (const list of [randoms, hard]) {
        const { kind, pos } = list[s + i * sets.length];
        positions.push({ id: `${name}-${String(positions.length + 1).padStart(3, "0")}`, kind, ...pos });
      }
    const set: PositionSet = { name, source: `Lichess game archive ${basename(archive)} (database.lichess.org, CC0)`, seed: SEED, depth: DEPTH, positions };
    const head = JSON.stringify({ ...set, positions: undefined }, null, 2).replace(/\n}$/, "");
    writeFileSync(join(root, "positions", `${name}.json`), `${head},\n  "positions": [\n${positions.map((p) => "    " + JSON.stringify(p)).join(",\n")}\n  ]\n}\n`);
    console.log(`positions/${name}.json: ${positions.length} positions`);
  });
  return 0;
}
