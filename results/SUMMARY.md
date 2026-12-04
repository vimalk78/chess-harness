# Results summary

28 submitted games, grouped by player and opponent. CI rewrites this file from the results in this folder after each push to main (`npm run results -- --write`), so don't edit it by hand.

| Player | Opponent | Games | W-D-L | Moves | Accuracy | Avg loss (cp) | Blunders/game | Mistakes/game | Re-asks/game | Stopped | Back-and-forth/game | Longest quiet run | Cost/game |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Attacker + notes · kimi-k3.1-pro | Attacker + notes · gemini-4-hydrogen | 1 | 0-0-1 | 51 | – | – | – | – | 2.0 | 0 | 7.0 | 9 | $5.18 |
| Attacker + notes · gemini-4-hydrogen | Attacker + notes · kimi-k3.1-pro | 1 | 1-0-0 | 52 | – | – | – | – | 0.0 | 0 | 3.0 | 7 | $1.70 |
| Planner + structured, long notes · ernie-5.5-flash-preview (free) | Planner + structured · ernie-5.5-flash-preview (free) | 1 | 0-0-1 | 29 | 84.0% | 122 | 3.0 | 1.0 | 3.0 | 3 | 1.0 | 5 | $0.00 |
| Planner + structured · ernie-5.5-flash-preview (free) | Planner + structured, long notes · ernie-5.5-flash-preview (free) | 1 | 1-0-0 | 30 | 87.2% | 80 | 4.0 | 0.0 | 0.0 | 0 | 1.0 | 7 | $0.00 |
| Planner + notes · particle-1 (free) | Stockfish 1320 | 1 | 1-0-0 | 46 | 93.0% | 39 | 3.0 | 0.0 | 0.0 | 0 | 0.0 | 5 | $0.00 |
| Attacker + notes · particle-1 (free) | Stockfish 1320 | 1 | 1-0-0 | 22 | 91.9% | 46 | 1.0 | 1.0 | 0.0 | 0 | 0.0 | 2 | $0.00 |
| Raw (no harness) · particle-1 (free) | Stockfish 1320 | 2 | 0-0-2 | 23 | 83.3% | 68 | 2.0 | 1.5 | 0.0 | 0 | 1.0 | 9 | $0.00 |
| Board only · ernie-5.5-flash-preview (free) | Stockfish 1600 | 1 | 1-0-0 | 83 | 94.8% | 43 | 1.0 | 0.0 | 2.0 | 1 | 7.0 | 13 | $0.00 |
| Planner + structured + move check · particle-1 (free) | Stockfish 1600 | 5 | 2-0-3 | 62 | 90.7% | 49 | 1.8 | 1.8 | 1.0 | 4 | 8.4 | 19 | $0.00 |
| Planner + structured · particle-1 (free) | Stockfish 1600 | 8 | 3-0-5 | 40 | 89.1% | 60 | 2.0 | 0.9 | 0.1 | 1 | 2.9 | 12 | $0.00 |
| Planner + threats · particle-1 (free) | Stockfish 1600 | 1 | 0-0-1 | 67 | 90.5% | 45 | 2.0 | 1.0 | 8.0 | 1 | 12.0 | 10 | $0.00 |
| Planner + full safety · particle-1 (free) | Stockfish 1600 | 1 | 0-0-1 | 37 | 92.9% | 55 | 1.0 | 1.0 | 4.0 | 0 | 3.0 | 6 | $0.00 |
| Planner + safety · particle-1 (free) | Stockfish 1600 | 1 | 0-0-1 | 45 | 89.4% | 66 | 1.0 | 2.0 | 6.0 | 2 | 6.0 | 7 | $0.00 |
| Planner + notes · particle-1 (free) | Stockfish 1600 | 1 | 0-0-1 | 30 | 87.6% | 86 | 3.0 | 1.0 | 0.0 | 0 | 1.0 | 3 | $0.00 |
| Attacker + notes · ernie-5.5-flash-preview (free) | Stockfish 1600 | 1 | 0-0-1 | 13 | 86.1% | 98 | 1.0 | 0.0 | 0.0 | 0 | 0.0 | 3 | $0.00 |
| Planner + structured, long notes · particle-1 (free) | Stockfish 1600 | 1 | 0-0-1 | 17 | 78.9% | 116 | 3.0 | 0.0 | 0.0 | 0 | 0.0 | 2 | $0.00 |
| Planner + structured · ernie-5.5-flash-preview (free) | Stockfish full | 1 | 0-0-1 | 22 | 91.9% | 46 | 0.0 | 1.0 | 1.0 | 1 | 2.0 | 3 | $0.00 |
| Calculator (analysis board) · particle-1 (free) | Stockfish full | 1 | 0-0-1 | 22 | 91.8% | 53 | 1.0 | 1.0 | 0.0 | 0 | 2.0 | 6 | $0.00 |

Moves: own moves per game. Accuracy, avg loss, blunders and mistakes come from Stockfish's review (– when a result has none). Back-and-forth: a piece moving straight back to the square it came from. Longest quiet run: most own moves in a row without a pawn move or capture. Stopped: replies the loop guard cut off.
