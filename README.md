# Rubik's Cube solver V2-B — three-axis Kociemba two-phase

A Node 22 program (`main.ts`, no dependencies, no network) that solves 10
scrambled 3×3×3 cubes in one run. It reads `/input/<id>/cube.txt` (54-letter
facelet strings, Kociemba order U,R,F,D,L,B; `MAKEFUN_INPUT_DIR` overrides
`/input`) and writes `/output/<id>/solution.txt` (space-separated moves,
`MAKEFUN_OUTPUT_DIR` overrides `/output`), creating each output directory.

## Approach

**Two-phase (Kociemba), on all three axes.** The solver is a from-scratch
two-phase search: phase 1 reaches the subgroup where corners and edges are
oriented and the four UD-slice edges sit in the UD slice (coordinates corner
twist 2187, edge flip 2048, slice 495); phase 2 finishes with only U/D
quarter turns and R/L/F/B half turns (coordinates corner permutation 40320,
non-slice edge permutation 40320, slice permutation 24). Both phases are
IDA* with admissible pruning tables, all computed at startup from the cube
model — nothing is shipped precomputed.

The improvement over the v1 entry (plain two-phase, one axis) is that the
subgroup is defined with respect to one pair of opposite faces (U/D). The
same cube, viewed with a different pair of faces on top (R/L or F/B), has a
different phase-1 distance and a different two-phase optimum. So the solver
runs the two-phase search on all three axes and keeps the shortest solution.
Only three axes are distinct: rotations that keep one axis on top give the
same subgroup. The axes are tried most-promising-first (smallest phase-1
lower bound), and the best solution found so far is shared across axes, so
later axes only search for something strictly shorter.

**Determinism.** Search is budgeted by NODE COUNT (7M nodes per cube per
axis), never by wall clock; there is no `Date.now`, no `Math.random`, and no
environment read that affects the output. Two runs produce byte-identical
outputs (verified by the grade-local L1 regrade and by a direct double run).

## What was tried and measured (and why there is no optimal phase)

The original V2-B plan was a hybrid: two-phase first, then a bounded IDA*
search over all 18 moves with a pattern-database heuristic, looking for a
solution strictly shorter than the two-phase result. That was prototyped and
measured before being dropped:

- Built at runtime: corner-permutation PDB (40,320 states, max distance 8),
  two 6-edge PDBs (665,280 states each, max distance 9), plus the
  twist/flip/slice pruning tables. Total table build ~1.1 s.
- The root heuristic on the practice cubes is only **7–8** (the twist/flip/
  slice tables are relaxations with diameter ~8, not 11–12), while optimal
  solutions are 16–18 moves — a gap of ~9–11 moves.
- IDA* with that heuristic grows **~12× per bound**: 22M nodes at bound 12,
  200M+ nodes at bound 13 (~12M nodes/s). Reaching bound 17–18 would need
  ~10¹² nodes. Full optimal search is infeasible in the 60 s / 512 MB budget,
  so no optimal phase is shipped; the node budget goes to the three
  two-phase axes instead, which is where the measured gain is.

The phase-1 lower bound does **not** predict which axis wins (4/10 on the
practice set), so the budget is split evenly across the three axes rather
than concentrated on one. Budget tuning, measured: 5M/axis and 10M/axis give
identical practice results (191 moves); on fresh-A 5M gives 732,783, 7M
743,338 and 10M 748,098, so 7M keeps most of the gain at ~10 s. A 30M/axis
run reaches 706,888 on practice (i003's 16 via the RL axis) but needs ~45 s
and is not shippable.

A meet-in-the-middle window-shortcut pass (replace a 10-move window of the
two-phase solution by a shorter equivalent sequence) was also prototyped and
dropped: on a 19-move solution it found **0 shortcuts in 10 windows** (the
windows are locally near-optimal; the slack is global, not local), at ~0.8 s
per window — far too expensive for no gain.

## Results

| set | v1 (one axis, 30M) | V2-B (three axes, 7M/axis) | gain |
|-----|---------------------|-----------------------------|------|
| practice (kit `grade-local`) | 662,198 (avg 19.5) | **684,838** (avg 19.1) | +22,640 |
| fresh-A | 714,988 | **743,338** (avg 18.8) | +28,350 |
| fresh-B | 680,368 (avg 19.5) | **729,422** (avg 18.6) | +49,054 |
| house baseline two-phase 1.0.0 (practice) | 564,967 | — | — |

Per-cube moves. Practice: i001 16, i002 19, i003 20, i004 20, i005 17,
i006 20, i007 20, i008 19, i009 20, i010 20. Fresh-A: 18, 20, 19, 18, 19,
19, 19, 21, 16, 19. Fresh-B: 20, 20, 18, 17, 16, 20, 18, 17, 20, 20.
The three-axis gain comes from the cubes where a non-UD axis wins: on the
practice set i002 (20→19, FB), i004 (21→20, RL) and i005 (19→17, FB); on
fresh-B i003 (20→18), i004 (20→17), i005 (19→16) and i010 (21→20).

Runtime ~10 s per run (grade-local: execution 1 10.3 s, execution 2 10.5 s
of the 60 s wall). Determinism: the grade-local L1 regrade reproduced the
outputs byte for byte, and a direct double run on fresh-B diffed identical.
All 10 cubes answered on every set (passed = 1).

## Files

- `main.ts` — the whole solver (cube model, tables, two-phase search, axis
  relabelling, driver). ~27 KB, well under the 1 MiB repository limit.
