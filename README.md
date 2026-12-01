# Rubik's Cube solver V3-A — three-axis two-phase + reversed-order second pass

A Node 22 program (`main.ts`, no dependencies, no network) that solves 10
scrambled 3×3×3 cubes in one run. It reads `/input/<id>/cube.txt` (54-letter
facelet strings, Kociemba order U,R,F,D,L,B; `MAKEFUN_INPUT_DIR` overrides
`/input`) and writes `/output/<id>/solution.txt` (space-separated moves,
`MAKEFUN_OUTPUT_DIR` overrides `/output`), creating each output directory.

## What changed vs V2-B

V2-B ran the Kociemba two-phase search on all three axes (UD, RL, FB) at 7M
nodes per cube per axis and kept the shortest solution. V3-A keeps that base
**exactly** (same budgets, same SLACK=3, same D1CAP=12, same forward move
order), then adds one more search per cube:

- The axis with the **smallest phase-1 lower bound** (rank 0) is searched a
  second time, with a **14M-node budget** and the phase-1 move-try order
  **reversed** (B′,B2,B, L′,L2,L, … instead of U,U2,U′, …).
- The extra pass only runs for an axis whose base search exhausted its
  budget, and it only keeps strictly shorter solutions, so it can never
  make a cube worse — only better or unchanged.

Why this works: the phase-1 DFS explores subtrees in move order and the
node budget cuts it off mid-tree, so the order decides *which* subgroup
states get a phase-2 attempt. Reversing the order explores a different
prefix of the same tree and reaches states the forward order never gets
to. Rank 0 is the axis where the extra pass pays: measured on the practice
set, extra passes on ranks 1 and 2 find nothing, while the rank-0 pass
alone recovers every gain the all-axes extra pass finds, at a third of
the cost.

## Measured results

Practice (`grade-local --driver process`, authoritative):

| version | practice | per-cube moves (i001..i010) | slowest exec |
|---------|----------|-----------------------------|--------------|
| V2-B | 684,838 | 16,19,20,20,17,20,20,19,20,20 | 11.4 s |
| **V3-A (this file)** | **704,756** | **16,19,17,20,17,20,20,19,20,19** | **18.0 s** |
| 30M/axis forward (unshippable ref) | 706,888 | — | ~45 s |

Fresh sets (direct runs, kit checker; sets C and D drawn fresh for this
round with `work/draw-fresh.mjs`, seeds `v3a-seed-C` / `v3a-seed-D`):

| set | V2-B | V3-A | delta |
|-----|------|------|-------|
| fresh-A | 743,338 | 753,792 | +10,454 |
| fresh-B | 729,422 | 729,422 | 0 |
| fresh-C | 719,221 | 746,271 | +27,050 |
| fresh-D | 690,741 | 709,737 | +18,996 |
| **mean A+B** | **736,380** | **741,607** | **+5,227** |
| **mean A+B+C+D** | **720,681** | **734,806** | **+14,125** |

V3-A never scores below V2-B on any measured set. The practice gain comes
from i003 (20→17) and i010 (20→19); the fresh gains from i008 21→20 (A),
i003 20→19 and i001 20→17 (C), i001 20→19 and i007 19→17 (D).

Determinism: budgets are node counts only — no clock, no randomness, no
environment reads affect the output. Verified by the grade-local L1
regrade ("reproduced byte for byte") and by a direct double run on
fresh-C (byte-identical outputs). All 10 cubes answered on every set.
Repo is this single file (26,992 bytes, well under the 1 MiB cap); all
tables are computed at runtime.

## What was tried and did not ship

Every candidate below was measured with `grade-local` on practice and
direct runs on fresh-A/B (plus C/D for the finalists). Full per-candidate
records live in `../v3a-experiments/` (`cand-<name>/main.ts`,
`out-<name>-fresh<X>/` outputs).

- **Bigger base budgets (10M/12M/14M per axis, forward only):** practice
  flat at 684,838; 12M/14M already past a third of the 60 s budget. The
  30M/axis run reaches 706,888 but needs ~45 s — not shippable.
- **SLACK 2 / 4, D1CAP 13 (forward only):** practice flat at 684,838;
  SLACK 2/4 are also slower (~17 s).
- **Greedy move ordering** (by child heuristic, all depths or depth ≤ 2):
  flat at 684,838, slower (~17–19 s).
- **Phase-2 iterative deepening** (optimal d2 per state): flat at
  684,838, ~17 s. First-win capped DFS stays.
- **Pure reversed order (7M, all axes):** practice 689,700 (i010 20→19)
  but fresh-A drops to 737,543 (i001 18→20) — order luck, not a real
  improvement; fresh mean falls below V2-B, so it cannot ship alone.
- **Forward base with a smaller budget + reversed extra** (3M+4M, 4M+3M,
  2M+5M, 4M+4M per axis): practice 689,700 for the working splits, but
  fresh-A falls to 732,783 — shrinking the forward base below 7M loses
  fresh-A i001's 18, which the reversed extra cannot recover. The forward
  base must stay at 7M.
- **Reversed extra on all axes (5M):** practice 689,700, fresh holds,
  but 22.8–27.1 s — over the 20 s envelope.
- **Reversed extra on ranks 1 / 2 only:** practice 684,838 — the gain
  lives on rank 0 alone.
- **Reversed extra on rank 0 at 5M / 7M / 10M:** practice 689,700;
  fresh-4 mean 722,955 / 727,276 / 730,809. The ladder keeps paying on
  fresh sets up to 14M.
- **Reversed extra on rank 0 at 12M / 14M / 16M / 18M:** practice
  704,756 for all four (i003 20→17 appears at 12M); fresh-4 mean
  733,382 / **734,806** / 734,806 / 734,806. The ladder saturates at
  14M, so 14M is picked — same scores as 16M/18M at lower runtime
  (18.0 s vs 19.7 s). i003's 16 (the 30M run's find) is not reached by
  any shippable reversed-extra budget.
- **Extra on ranks 0+1, extra SLACK 4:** same scores as rank-0-only at
  the same budget, slower. Not shipped.

## Running it

```sh
# practice set, graded
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
# any set, direct
MAKEFUN_INPUT_DIR=<input> MAKEFUN_OUTPUT_DIR=<out> node main.ts
```
