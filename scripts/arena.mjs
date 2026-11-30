// Batch runner: plays games with no browser (see src/cli/arena.node.ts, or `npm run arena -- --help`).
// The site's code is TypeScript written for a bundler, so it is loaded through Vite's dev server
// in middleware mode (no HTTP server is started).
import { execSync } from "node:child_process";
import { join } from "node:path";
import { createServer } from "vite";

const root = join(import.meta.dirname, "..");
const git = (cmd) => {
  try {
    return execSync(`git ${cmd}`, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};
// The commit the games are played on, like the site records; "+local" when there are uncommitted changes.
const sha = git("rev-parse --short=7 HEAD") || "dev";
const arenaVersion = git("status --porcelain --untracked-files=no") ? `${sha}+local` : sha;

const server = await createServer({
  root,
  configFile: join(root, "vite.config.ts"),
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
  logLevel: "error",
  define: { __ARENA_VERSION__: JSON.stringify(arenaVersion) },
});
let code = 1;
try {
  const { main } = await server.ssrLoadModule("/src/cli/arena.node.ts");
  code = await main(process.argv.slice(2), root, arenaVersion);
} finally {
  await server.close();
}
process.exit(code);
