# Nonogram Solver — make.fun entry 2

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Entry 2 for the [nonogram-solver-01-run-20261202 bounty](https://make.fun/c/nonogram-solver-01-run-20261202)
on [make.fun](https://make.fun): a deterministic Node 22 solver (erasable TypeScript,
stdlib only) that answers a whole set of 10 nonogram puzzles in one run, within the
60-second wall budget.

## How it works

- **Exact line solving** — forward/backward DP per row and column, iterated to a
  fixed point.
- **Full probing** — every unknown cell is tried both ways; a value that
  contradicts is ruled out and cells both trials agree on are fixed. This is
  what cracks the medium puzzles.
- **Depth-first search** — placement-count branching: the branch cell is the
  most informative unknown cell of the tightest line, values tried in
  majority order, with seeded restarts.
- **Simulated annealing** (large puzzles) — row-preserving moves (block shift /
  jump / whole-row resample) over row placements; a column's cost is the exact
  minimum number of cell flips that would satisfy its clue. Seeded, work-budgeted.

Everything is deterministic: all randomness comes from a seeded PRNG and every
budget is a work count, never the wall clock — two runs produce byte-identical
output.

## Practice score

| Puzzle | Size | Result |
| --- | --- | --- |
| i001–i006 | 22x17 – 49x40 | solved (1,000,000 each) |
| i007–i010 | 60x66 – 65x69 | unsolved (0) |

**Total: 600,000** (6/10 puzzles), wall ~16.5 s of the 60 s budget, deterministic.

## Run

```sh
MAKEFUN_INPUT_DIR=<practice/input> MAKEFUN_OUTPUT_DIR=<out> node main.ts
```

`main.ts` reads `<input>/<id>/puzzle.txt` and writes `<output>/<id>/solution.txt`
(`#` filled, `.` empty).
