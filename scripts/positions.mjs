// Position test: compares harnesses on a fixed set of positions (see src/cli/positions.node.ts,
// or `npm run positions -- --help`). `make` builds the sets (src/cli/makePositions.node.ts).
import { run } from "./load.mjs";

await run(process.argv[2] === "make" ? "/src/cli/makePositions.node.ts" : "/src/cli/positions.node.ts");
