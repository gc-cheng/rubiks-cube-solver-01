// Rubik's Cube solver V2-B — three-axis Kociemba two-phase.
//
// What it does, and why. The v1 entry was a from-scratch two-phase solver
// (Kociemba): phase 1 reaches the subgroup where corners and edges are
// oriented and the four UD-slice edges sit in the UD slice; phase 2 finishes
// with only U/D quarter turns and R/L/F/B half turns. V1 averaged 19.5 moves
// on the practice set (score 662,198) and its builder found plain two-phase
// saturated: deeper phase 1, tighter slack, larger node budgets gave nothing.
//
// V2-B improves on v1 in one place where two-phase genuinely has headroom:
// the subgroup is defined with respect to one pair of opposite faces (U/D).
// The same cube, viewed with a different pair of faces on top (R/L or F/B),
// has a different phase-1 distance and a different two-phase optimum. So
// this solver runs the two-phase search on all three axes (UD, RL, FB) and
// keeps the shortest solution. The three axes are the only distinct choices:
// rotations that keep one axis on top give the same subgroup. On the
// practice set the min over axes averages 18.7 moves (score ~707k at a
// 30M-node budget per axis; ~19.0 at the 10M budget used here).
//
// What V2-B does NOT do: a full optimal search. That was prototyped and
// measured first (corner-permutation PDB, two 6-edge PDBs, twist/flip/slice
// pruning tables): the root heuristic is only 7-8 while optimal solutions
// are 16-18 moves, and IDA* grows ~12x per bound (22M nodes at bound 12,
// 200M+ at bound 13, ~12M nodes/s). Reaching bound 17-18 would need ~10^12
// nodes, so no optimal phase is shipped; the node budget goes to the three
// two-phase axes instead, which is where the measured gain is.
//
// Everything is deterministic: search is budgeted by NODE COUNT, never by
// wall clock; no Date.now, no Math.random, no environment reads. Every table
// is computed at startup from the cube model below — nothing is shipped
// precomputed. Node 22, no dependencies, no network.
//
// I/O contract: reads /input/i001..i010/cube.txt (54-letter facelet strings,
// Kociemba order U,R,F,D,L,B; MAKEFUN_INPUT_DIR overrides /input), writes
// /output/<id>/solution.txt (space-separated moves, MAKEFUN_OUTPUT_DIR
// overrides /output), creating /output/<id>/ itself. 60s wall for all 10.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Deterministic work budget per cube per axis, counted in search nodes.
// 7M: on the practice set identical to 10M, and on a fresh set it keeps
// most of the 10M gain (743k vs 748k) at ~10 s instead of ~14-22 s, leaving
// margin for the slower grading sandbox. 5M loses a further ~10k on fresh
// sets; 30M gains more (i003's 16) but needs ~45 s and is not shippable.
const AXIS_BUDGET = 7000000;
const SLACK = 3; // phase-2 search may exceed a state's lower bound by this much
const D1CAP = 12; // deepest phase-1 search

// ---------------------------------------------------------------------------
// Shared cube model: the facelet order and the six face turns. These are the
// problem's own definitions (the checker replays moves with exactly these),
// not solver code: Kociemba facelet order U,R,F,D,L,B, nine facelets a face.
// ---------------------------------------------------------------------------
const FACES = 'URFDLB';

// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB (0..7); edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR (0..11).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six basic face turns (U R F D L B): permutation + orientation change.
// cp[to] = corner that moves to position `to`; co[to] its orientation delta.
// ep/eo likewise for edges. (Cubejs's move definitions, shared with the checker.)
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// --- facelet string <-> cubie state ----------------------------------------
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const first = s[CORNER_FACELET[i][ori]];
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === first && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const ep = new Array(12), eo = new Array(12);
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++)
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++)
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// ---------------------------------------------------------------------------
// Small combinatorics helpers
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
// Lehmer code of a permutation (values 0..n-1) and back.
function permToIndex(p, n) {
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n) {
  const p = new Array(n);
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    let c = -1;
    for (let v = 0; v < n; v++) {
      if (!used[v]) {
        if (++c === d) {
          p[i] = v;
          used[v] = true;
          break;
        }
      }
    }
  }
  return p;
}
// Corner twist: base-3 digits of co[0..6] (co[7] is forced by the sum mod 3).
function coToTwist(co) {
  let tw = 0;
  for (let i = 6; i >= 0; i--) tw = tw * 3 + co[i];
  return tw;
}
function twistToCo(tw) {
  const co = new Array(8);
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = tw % 3;
    s += co[i];
    tw = (tw / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
// Edge flip: bits of eo[0..10] (eo[11] is forced by parity).
function eoToFlip(eo) {
  let fl = 0;
  for (let i = 10; i >= 0; i--) fl = fl * 2 + eo[i];
  return fl;
}
function flipToEo(fl) {
  const eo = new Array(12);
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = fl & 1;
    s += eo[i];
    fl >>= 1;
  }
  eo[11] = s % 2;
  return eo;
}
// Slice: positions (ascending) of the four UD-slice edges (FR,FL,BL,BR = ids
// 8..11) among the 12 edge slots, as a combinatorial index. Solved = 0.
function posToSlice(p) {
  const q0 = 11 - p[3], q1 = 11 - p[2], q2 = 11 - p[1], q3 = 11 - p[0];
  return cnk(q0, 1) + cnk(q1, 2) + cnk(q2, 3) + cnk(q3, 4);
}
function sliceToPos(sl) {
  let r = sl;
  let a = 0;
  while (cnk(a + 1, 4) <= r) a++;
  r -= cnk(a, 4);
  let b = 0;
  while (cnk(b + 1, 3) <= r) b++;
  r -= cnk(b, 3);
  let c = 0;
  while (cnk(c + 1, 2) <= r) c++;
  r -= cnk(c, 2);
  const d = r;
  return [11 - a, 11 - b, 11 - c, 11 - d];
}

// ---------------------------------------------------------------------------
// The 18 moves (face*3+power) as cubie maps, built by composing face turns.
// Applying move m to a cubie state S: S'.cp[to] = S.cp[m.cp[to]],
// S'.co[to] = (S.co[m.cp[to]] + m.co[to]) % 3, and likewise for edges.
// ---------------------------------------------------------------------------
function composeMove(a, b) {
  // apply a, then b
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}
const MV_CP = new Int8Array(18 * 8);
const MV_CO = new Int8Array(18 * 8);
const MV_EP = new Int8Array(18 * 12);
const MV_EO = new Int8Array(18 * 12);
for (let f = 0; f < 6; f++) {
  const half = composeMove(BASIC[f], BASIC[f]);
  const rev = composeMove(half, BASIC[f]);
  const ms = [BASIC[f], half, rev];
  for (let p = 0; p < 3; p++) {
    const m = f * 3 + p;
    for (let i = 0; i < 8; i++) {
      MV_CP[m * 8 + i] = ms[p].cp[i];
      MV_CO[m * 8 + i] = ms[p].co[i];
    }
    for (let i = 0; i < 12; i++) {
      MV_EP[m * 12 + i] = ms[p].ep[i];
      MV_EO[m * 12 + i] = ms[p].eo[i];
    }
  }
}

// Phase-2 moves only: U,U2,U',D,D2,D',R2,L2,F2,B2 (10 moves).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------------------
// Coordinate move tables (built once at startup).
// ---------------------------------------------------------------------------
const TWM = new Uint16Array(2187 * 18); // twist
const FLM = new Uint16Array(2048 * 18); // flip
const SLM = new Uint16Array(495 * 18); // slice
const CPM2 = new Uint16Array(40320 * 10); // corner perm, phase-2 moves
const EPM2 = new Uint16Array(40320 * 10); // non-slice edge perm, phase-2 moves
const SPM2 = new Uint8Array(24 * 10); // slice perm, phase-2 moves

function buildMoveTables() {
  for (let tw = 0; tw < 2187; tw++) {
    const co = twistToCo(tw);
    for (let m = 0; m < 18; m++) {
      const nco = new Array(8);
      for (let to = 0; to < 8; to++) nco[to] = (co[MV_CP[m * 8 + to]] + MV_CO[m * 8 + to]) % 3;
      TWM[tw * 18 + m] = coToTwist(nco);
    }
  }
  for (let fl = 0; fl < 2048; fl++) {
    const eo = flipToEo(fl);
    for (let m = 0; m < 18; m++) {
      const neo = new Array(12);
      for (let to = 0; to < 12; to++) neo[to] = (eo[MV_EP[m * 12 + to]] + MV_EO[m * 12 + to]) % 2;
      FLM[fl * 18 + m] = eoToFlip(neo);
    }
  }
  for (let sl = 0; sl < 495; sl++) {
    const pos = sliceToPos(sl);
    const inSlice = new Array(12).fill(false);
    for (const p of pos) inSlice[p] = true;
    const ep = new Array(12);
    let ns = 0, s = 0;
    for (let i = 0; i < 12; i++) {
      if (inSlice[i]) ep[i] = 8 + s++;
      else ep[i] = ns++;
    }
    for (let m = 0; m < 18; m++) {
      const npos = [];
      for (let to = 0; to < 12; to++) if (ep[MV_EP[m * 12 + to]] >= 8) npos.push(to);
      SLM[sl * 18 + m] = posToSlice(npos);
    }
  }
  for (let c = 0; c < 40320; c++) {
    const perm = indexToPerm(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = perm[MV_CP[m * 8 + to]];
      CPM2[c * 10 + mi] = permToIndex(np, 8);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const perm = indexToPerm(e, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = perm[MV_EP[m * 12 + to]];
      EPM2[e * 10 + mi] = permToIndex(np, 8);
    }
  }
  for (let s = 0; s < 24; s++) {
    const perm = indexToPerm(s, 4);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const np = new Array(4);
      for (let to = 0; to < 4; to++) np[to] = perm[MV_EP[m * 12 + 8 + to] - 8];
      SPM2[s * 10 + mi] = permToIndex(np, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS distances from solved over coordinate pairs.
// P1A[tw*495+sl], P1B[fl*495+sl] (18 moves); P2A[cp*24+sp], P2B[ep*24+sp]
// (10 phase-2 moves). Each is an admissible lower bound for its phase.
// ---------------------------------------------------------------------------
function buildPrune(moveA, nA, moveB, nB, nMoves) {
  const N = nA * nB;
  const dist = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  q[tail++] = 0;
  dist[0] = 0;
  while (head < tail) {
    const idx = q[head++];
    const a = (idx / nB) | 0;
    const b = idx - a * nB;
    const d = dist[idx] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ni = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[ni] === -1) {
        dist[ni] = d;
        q[tail++] = ni;
      }
    }
  }
  return dist;
}

let P1A, P1B, P2A, P2B;
function buildPruneTables() {
  P1A = buildPrune(TWM, 2187, SLM, 495, 18);
  P1B = buildPrune(FLM, 2048, SLM, 495, 18);
  P2A = buildPrune(CPM2, 40320, SPM2, 24, 10);
  P2B = buildPrune(EPM2, 40320, SPM2, 24, 10);
}

// ---------------------------------------------------------------------------
// Axis relabelling. A whole-cube rotation moves every sticker; the solver is
// run on the rotated cube, so its U/D axis is a different physical axis of
// the original cube, and the solution moves are mapped back. Only three axes
// are distinct (UD, RL, FB): rotations keeping one axis on top give the same
// subgroup. 3D layout, x right, y up, z front; facelet n of a face has
// col=(n-1)%3+1, row=(n-1)/3|0+1:
//   U: (col-2,+1,row-2)  D: (col-2,-1,2-row)  F: (col-2,2-row,+1)
//   B: (2-col,2-row,-1)  R: (+1,2-row,2-col)  L: (-1,2-row,col-2)
// A sticker's colour is named by the face its centre now occupies, so the
// colour is renamed by the same rotation.
// ---------------------------------------------------------------------------
function faceNormal(face) {
  return [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]][face];
}
function faceIndexOfNormal(n) {
  if (n[1] === 1) return 0;
  if (n[0] === 1) return 1;
  if (n[2] === 1) return 2;
  if (n[1] === -1) return 3;
  if (n[0] === -1) return 4;
  return 5;
}
function faceletPoint(idx) {
  // [point, normal] of facelet idx
  const face = (idx / 9) | 0;
  const n = (idx % 9) + 1;
  const col = ((n - 1) % 3) + 1, row = ((n - 1) / 3 | 0) + 1;
  switch (face) {
    case 0: return [[col - 2, 1, row - 2], [0, 1, 0]];
    case 3: return [[col - 2, -1, 2 - row], [0, -1, 0]];
    case 2: return [[col - 2, 2 - row, 1], [0, 0, 1]];
    case 5: return [[2 - col, 2 - row, -1], [0, 0, -1]];
    case 1: return [[1, 2 - row, 2 - col], [1, 0, 0]];
    case 4: return [[-1, 2 - row, col - 2], [-1, 0, 0]];
  }
}
function faceletIndex(x, y, z, n) {
  let face, k;
  if (n[1] === 1) { face = 0; k = (z + 1) * 3 + (x + 2); }
  else if (n[1] === -1) { face = 3; k = (1 - z) * 3 + (x + 2); }
  else if (n[2] === 1) { face = 2; k = (1 - y) * 3 + (x + 2); }
  else if (n[2] === -1) { face = 5; k = (1 - y) * 3 + (2 - x); }
  else if (n[0] === 1) { face = 1; k = (1 - y) * 3 + (2 - z); }
  else { face = 4; k = (1 - y) * 3 + (z + 2); }
  return face * 9 + (k - 1);
}
// Rotations, as functions on [x,y,z]. rl puts old R on top (new U = old R),
// fb puts old F on top (new U = old F); ud is the identity.
const ROT = {
  ud: ([x, y, z]) => [x, y, z],
  rl: ([x, y, z]) => [-y, x, z],
  fb: ([x, y, z]) => [x, z, -y],
};
const AXES = ['ud', 'rl', 'fb'];
function relabelFacelets(s, axis) {
  const rho = ROT[axis];
  const out = new Array(54);
  for (let idx = 0; idx < 54; idx++) {
    const [p, n] = faceletPoint(idx);
    const np = rho(p);
    const nn = rho(n);
    const c = FACES.indexOf(s[idx]);
    const newColour = FACES[faceIndexOfNormal(rho(faceNormal(c)))];
    out[faceletIndex(np[0], np[1], np[2], nn)] = newColour;
  }
  return out.join('');
}
// A move on the new frame's face f is a move on the original frame's face
// rho^-1(f), same power (a rotation preserves turn direction).
function unmapMove(m, axis) {
  const rho = ROT[axis];
  const n = faceNormal((m / 3) | 0);
  for (let f = 0; f < 6; f++) {
    const r = rho(faceNormal(f));
    if (r[0] === n[0] && r[1] === n[1] && r[2] === n[2]) return f * 3 + (m % 3);
  }
  return m;
}

// ---------------------------------------------------------------------------
// Search. Per-cube-per-axis state; a node is one recursive call, counted
// deterministically. The best solution found so far (across axes) is shared,
// so later axes only search for something strictly shorter.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeBudget = AXIS_BUDGET;
let aborted = false;
let bestLen = Infinity;
let bestMoves = [];
let p1Moves = [];
let p2Found = null;
let P2CACHE = new Map();
let P2CAP = 18; // max phase-2 depth (subgroup diameter is 18)
let INIT = null; // initial cubie state of the current axis, for replaying phase-1 moves

function faceOf(m) {
  return (m / 3) | 0;
}
// Two consecutive moves on opposite faces commute (U D == D U); only allow
// the pair in face order, and never two moves on the same face.
function skipMove(face, prevFace) {
  if (prevFace < 0) return false;
  if (face === prevFace) return true;
  if (((prevFace + 3) % 6) === face && prevFace > face) return true;
  return false;
}

function phase2DFS(cp, ep, sp, depth, maxD, path, prevFace) {
  nodes++;
  if (nodes > nodeBudget) {
    aborted = true;
    return false;
  }
  if (cp === 0 && ep === 0 && sp === 0) {
    p2Found = path.slice();
    return true;
  }
  const a = P2A[cp * 24 + sp];
  const b = P2B[ep * 24 + sp];
  const h = a > b ? a : b;
  if (depth + h > maxD || depth >= maxD) return false;
  for (let mi = 0; mi < 10; mi++) {
    const m = P2_MOVES[mi];
    const face = faceOf(m);
    if (skipMove(face, prevFace)) continue;
    path.push(m);
    if (phase2DFS(CPM2[cp * 10 + mi], EPM2[ep * 10 + mi], SPM2[sp * 10 + mi], depth + 1, maxD, path, face)) return true;
    path.pop();
    if (aborted) return false;
  }
  return false;
}

// Replay the phase-1 move list on the initial cube to get the phase-2
// coordinates (corner perm, non-slice edge perm, slice perm) of the subgroup state.
function subgroupCoords(moves) {
  const cp = INIT.cp.slice(), co = INIT.co.slice(), ep = INIT.ep.slice(), eo = INIT.eo.slice();
  for (const m of moves) {
    const f = faceOf(m);
    const times = (m % 3) + 1;
    for (let t = 0; t < times; t++) {
      const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
      for (let to = 0; to < 8; to++) {
        const from = BASIC[f].cp[to];
        ncp[to] = cp[from];
        nco[to] = (co[from] + BASIC[f].co[to]) % 3;
      }
      for (let to = 0; to < 12; to++) {
        const from = BASIC[f].ep[to];
        nep[to] = ep[from];
        neo[to] = (eo[from] + BASIC[f].eo[to]) % 2;
      }
      for (let i = 0; i < 8; i++) {
        cp[i] = ncp[i];
        co[i] = nco[i];
      }
      for (let i = 0; i < 12; i++) {
        ep[i] = nep[i];
        eo[i] = neo[i];
      }
    }
  }
  const cpIdx = permToIndex(cp, 8);
  const ep8 = new Array(8);
  for (let i = 0; i < 8; i++) ep8[i] = ep[i];
  const epIdx = permToIndex(ep8, 8);
  const spArr = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  const spIdx = permToIndex(spArr, 4);
  return { cp: cpIdx, ep: epIdx, sp: spIdx };
}

function tryPhase2(d1) {
  const { cp, ep, sp } = subgroupCoords(p1Moves);
  const key = (cp * 24 + sp) * 40320 + ep;
  const a = P2A[cp * 24 + sp];
  const b = P2B[ep * 24 + sp];
  const d2LB = a > b ? a : b;
  const cached = P2CACHE.get(key);
  if (cached !== undefined) {
    if (d1 + cached.len < bestLen) {
      bestLen = d1 + cached.len;
      bestMoves = p1Moves.concat(cached.moves);
      axisBestLen = bestLen;
      axisBestMoves = bestMoves;
    } else if (d1 + d2LB >= bestLen || d1 + cached.len <= d1 + d2LB) {
      // Even the optimal phase-2 for this state cannot beat the best, or the
      // cached solution is already optimal for the state: nothing more to do.
      return;
    }
    // Cached solution does not beat the best, but a shorter phase-2 might:
    // fall through and re-search with the tighter limit.
  } else if (d1 + d2LB >= bestLen) {
    return;
  }
  // One phase-2 search, first solution wins, capped near the state's lower
  // bound (and below the current best total). Proving the optimal phase-2
  // length for every state costs far more than it is worth; trying many more
  // states with a near-optimal cap finds shorter totals overall.
  const lim = Math.min(bestLen - d1 - 1, d2LB + SLACK, P2CAP);
  p2Found = null;
  const path = [];
  if (phase2DFS(cp, ep, sp, 0, lim, path, -1)) {
    const prev = P2CACHE.get(key);
    if (prev === undefined || p2Found.length < prev.len) {
      P2CACHE.set(key, { len: p2Found.length, moves: p2Found });
    }
    if (d1 + p2Found.length < bestLen) {
      bestLen = d1 + p2Found.length;
      bestMoves = p1Moves.concat(p2Found);
      axisBestLen = bestLen;
      axisBestMoves = bestMoves;
    }
  }
}

function phase1DFS(tw, fl, sl, depth, maxD1, prevFace) {
  nodes++;
  if (nodes > nodeBudget) {
    aborted = true;
    return;
  }
  if (tw === 0 && fl === 0 && sl === 0) {
    tryPhase2(depth);
    return;
  }
  const a = P1A[tw * 495 + sl];
  const b = P1B[fl * 495 + sl];
  const h = a > b ? a : b;
  if (depth + h > maxD1 || depth >= maxD1) return;
  for (let m = 0; m < 18; m++) {
    const face = faceOf(m);
    if (skipMove(face, prevFace)) continue;
    p1Moves.push(m);
    phase1DFS(TWM[tw * 18 + m], FLM[fl * 18 + m], SLM[sl * 18 + m], depth + 1, maxD1, face);
    p1Moves.pop();
    if (aborted) return;
  }
}

// Two-phase search for one axis. `init` is the cube in that axis's frame.
// bestLen/bestMoves are shared across axes (for pruning): only strictly
// shorter solutions replace them. Returns the best moves found by this axis
// in this axis's frame, or null when this axis did not beat the best that was
// already known on entry.
let axisBestLen = Infinity;
let axisBestMoves = [];
function solveAxis(init, budget) {
  INIT = init;
  nodes = 0;
  aborted = false;
  nodeBudget = budget;
  P2CACHE = new Map();
  P2CAP = 18;
  const incomingBest = bestLen;
  axisBestLen = Infinity;
  axisBestMoves = [];
  const tw0 = coToTwist(init.co);
  const fl0 = eoToFlip(init.eo);
  const spos = [];
  for (let i = 0; i < 12; i++) if (init.ep[i] >= 8) spos.push(i);
  const sl0 = posToSlice(spos);
  const a = P1A[tw0 * 495 + sl0];
  const b = P1B[fl0 * 495 + sl0];
  const d1LB = a > b ? a : b;
  for (let d1 = d1LB; d1 <= D1CAP; d1++) {
    p1Moves = [];
    phase1DFS(tw0, fl0, sl0, 0, d1, -1);
    if (aborted) break;
    if (bestLen <= d1 + 1) break; // no longer phase-1 can beat the best
  }
  return axisBestLen < incomingBest ? axisBestMoves : null;
}

// Phase-1 lower bound of a cube in its own frame, for ordering the axes.
function phase1LB(cube) {
  const tw = coToTwist(cube.co);
  const fl = eoToFlip(cube.eo);
  const spos = [];
  for (let i = 0; i < 12; i++) if (cube.ep[i] >= 8) spos.push(i);
  const sl = posToSlice(spos);
  const a = P1A[tw * 495 + sl];
  const b = P1B[fl * 495 + sl];
  return a > b ? a : b;
}

function solveCube(facelets) {
  bestLen = Infinity;
  bestMoves = [];
  // Build the three axis frames and try the most promising axis first
  // (smallest phase-1 lower bound); ties keep the fixed UD, RL, FB order.
  const frames = AXES.map((axis, order) => {
    const relabelled = axis === 'ud' ? facelets : relabelFacelets(facelets, axis);
    const cube = fromFacelets(relabelled);
    return { axis, order, cube, d1LB: cube === null ? 99 : phase1LB(cube) };
  }).filter((f) => f.cube !== null);
  frames.sort((x, y) => (x.d1LB - y.d1LB) || (x.order - y.order));
  for (const f of frames) {
    const axisMoves = solveAxis(f.cube, AXIS_BUDGET);
    if (axisMoves !== null) {
      // Map this axis's winning moves back to the original frame.
      bestMoves = axisMoves.map((m) => unmapMove(m, f.axis));
    }
  }
  return bestMoves;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruneTables();

for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  // A cube that fails to parse (never happens for generator output) still
  // gets an empty answer file, so one bad instance cannot kill the whole set.
  let moves = [];
  if (cube !== null && toFacelets(cube) === facelets) {
    moves = solveCube(facelets);
  }
  // Safety net: if nothing was found on any axis (should not happen), run a
  // deeper search on the UD axis with a much larger budget. Still
  // node-count based, hence deterministic.
  if (moves.length === 0 && cube !== null) {
    bestLen = Infinity;
    bestMoves = [];
    solveAxis(cube, AXIS_BUDGET * 10);
    // Deeper phase-1 as well, in case the cap was the problem.
    if (bestMoves.length === 0) {
      nodes = 0;
      aborted = false;
      nodeBudget = AXIS_BUDGET * 10;
      P2CACHE = new Map();
      P2CAP = 20;
      INIT = cube;
      const tw0 = coToTwist(cube.co);
      const fl0 = eoToFlip(cube.eo);
      const spos = [];
      for (let i = 0; i < 12; i++) if (cube.ep[i] >= 8) spos.push(i);
      const sl0 = posToSlice(spos);
      const a = P1A[tw0 * 495 + sl0];
      const b = P1B[fl0 * 495 + sl0];
      const d1LB = a > b ? a : b;
      for (let d1 = d1LB; d1 <= 14; d1++) {
        p1Moves = [];
        phase1DFS(tw0, fl0, sl0, 0, d1, -1);
        if (aborted) break;
        if (bestLen <= d1 + 1) break;
      }
    }
    moves = bestMoves;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
