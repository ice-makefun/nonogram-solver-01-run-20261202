# Nonogram solver

A single-file solver (`main.ts`, plain JavaScript, no dependencies) that
answers every nonogram in a set: it reads each `puzzle.txt` under
`MAKEFUN_INPUT_DIR` and writes `solution.txt` per instance under
`MAKEFUN_OUTPUT_DIR`.

## Algorithm

Each row and column is solved exactly with a forward/backward dynamic
program over the clue's blocks: the tables record which block prefixes
fit to the left and which suffixes fit to the right, and a cell is forced
when every feasible placement agrees on it. Rows and columns are
propagated to a fixed point, touching only dirty lines. When propagation
stalls, probing tries every open cell both ways — a value that
contradicts is ruled out and the cells both trials agree on are kept —
and finally an iterative depth-first search branches on the first open
cell of the row or column with the fewest open cells, filled first. All
budgets are counted in line solves, never in wall time, so two runs
write byte-identical output.

## Run it locally on the practice set

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=../kit/nonogram-solver-01-run-20261202-kit/practice/input \
MAKEFUN_OUTPUT_DIR=out node main.ts
```

Practice score: 600,000 (i001–i006 solved, i007–i010 unsolved), about
22 seconds for the whole set.
