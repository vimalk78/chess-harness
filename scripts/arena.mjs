// Batch runner: plays games with no browser (see src/cli/arena.node.ts, or `npm run arena -- --help`).
import { run } from "./load.mjs";

await run("/src/cli/arena.node.ts");
