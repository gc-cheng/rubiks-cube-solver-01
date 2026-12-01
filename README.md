# Rubik's Cube solver — two-phase (Kociemba), from scratch

`main.ts` solves all 10 cubes of a set in one run. Node 22, no dependencies,
no network, no clock reads, no randomness.

## How it works

- **Cubie model.** The cube is parsed from the 54-letter facelet string
  (Kociemba order U,R,F,D,L,B) into corner/edge permutation + orientation.
  The six face turns are the problem's own definitions (the ones the checker
  replays), so the solver and the checker always agree on what a move does.
- **Two phases.** Phase 1 moves the cube into the subgroup where corners and
  edges are oriented and the four UD-slice edges sit in the UD slice
  (coordinates: twist 2187, flip 2048, slice 495). Phase 2 finishes it using
  only U/D quarter turns and R/L/F/B half turns (coordinates: corner
  permutation 40320, non-slice edge permutation 40320, slice permutation 24).
- **Tables computed at startup.** All coordinate move tables and all four
  pruning tables (twist+slice, flip+slice, corner+slice, edge+slice) are
  built by BFS when the program starts. Nothing is shipped precomputed, so
  the repository stays tiny.
- **Search.** IDA* over phase-1 depth (iterative deepening), trying phase 2
  at every subgroup state reached; phase 2 is a first-solution-wins IDA*
  capped near the state's lower bound (and below the current best total).
  The best solution found is kept. Two consecutive moves on opposite faces
  are only tried in face order (U D, R L, F B), which removes duplicate
  sequences — the same rule the scramble generator uses.
- **Deterministic budget.** The search is cut off by a NODE COUNT
  (30,000,000 per cube), never by the wall clock, so two runs produce
  byte-identical outputs. A safety net (10x budget, deeper phase 1 and
  phase 2) runs only if no solution was found at all, which never happens
  in practice — two-phase always finds one.

## Results (kit scorer, practice set)

| cube | moves | points |
|------|-------|--------|
| i001 | 16 | 812.5 |
| i002 | 20 | 650.0 |
| i003 | 20 | 592.0 |
| i004 | 21 | 555.6 |
| i005 | 19 | 767.3 |
| i006 | 20 | 592.0 |
| i007 | 20 | 592.0 |
| i008 | 19 | 698.6 |
| i009 | 20 | 712.0 |
| i010 | 20 | 650.0 |

**Practice total: 662,198** (house baseline two-phase 1.0.0: 564,967).
Two freshly drawn random sets scored 713,059 and 647,830, so the solver
generalises to unseen cubes. Runtime ≈ 11 s for a 10-cube set on this
machine (limit 60 s). Two runs on the practice set are byte-identical.

## Run locally

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

`main.ts` is plain JavaScript in a `.ts` file (erasable TypeScript); Node 22
runs it as-is.
