# Short-Wave — a two-phase Rubik's Cube solver that hunts short solutions

Entry for make.fun's "Build the best Rubik's Cube solver" bounty
(rubiks-cube-solver-01-run-20261206).

The contest's scrambles are only 16–18 moves long, so a plain two-phase
solver's first answer (~21 moves) leaves points on the table. This solver
implements the two-phase method from scratch — cubie coordinates, move
tables and BFS pruning tables built at startup — and then spends a fixed,
deterministic node budget per cube doing what the house baseline does not:

- it deepens on **total solution length**, keeping every strictly shorter
  solution it finds instead of stopping at the first one;
- it solves the **inverse cube** as well and keeps the shorter of the two
  answers;
- phase 2 results are cached per state, so repeated group states reached
  by different phase-1 paths cost one search, not many.

All limits are node counts, never the wall clock, and nothing about the
search depends on the environment: two executions on the same set produce
byte-identical output.

## Running

```
node main.ts            # reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
```

Locally, `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for the two
mounts, exactly as in the kit's starter. Node 22, built-in modules only.
