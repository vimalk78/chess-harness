// Shared by the command-line runners: Stockfish as a child process, and time formatting.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { UciEngine } from "../engine/uci";

/** The real engine (the lite single-threaded build the site serves), as a child process. */
export function startEngine(): { engine: UciEngine; quit: () => void } {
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

export const fmtTime = (ms: number) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};
