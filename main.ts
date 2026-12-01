// Rubik's Cube solver — two-phase (Kociemba) algorithm, implemented from scratch.
//
// A cube is solved in two phases. Phase 1 moves it into the subgroup where all
// corners and edges are oriented and the four UD-slice edges sit in the UD slice
// (coordinates: corner twist 2187, edge flip 2048, slice 495). Phase 2 finishes
// it with only U/D quarter turns and R/L/F/B half turns (coordinates: corner
// permutation 40320, non-slice edge permutation 40320, slice permutation 24).
// Every table is computed at startup from the cube model below — nothing is
// shipped precomputed. The search is IDA* with admissible pruning tables and a
// deterministic NODE-COUNT budget per cube (never the wall clock), so two runs
// produce byte-identical output. The shortest solution found within the budget
// is returned; a first solution is always found quickly, then improved on.
//
// Node 22, no dependencies, no network, no clock reads, no randomness.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DEBUG = false; // set true only while developing; stderr diagnostics only
// Deterministic work budget per cube, counted in search nodes.
let NODE_BUDGET = 30000000;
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
// Search. Per-cube state; a node is one recursive call, counted deterministically.
// ---------------------------------------------------------------------------
let nodes = 0;
let aborted = false;
let bestLen = Infinity;
let bestMoves = [];
let p1Moves = [];
let p2Found = null;
let P2CACHE = new Map();
let P2CAP = 18; // max phase-2 depth (subgroup diameter is 18)
let INIT = null; // initial cubie state, for replaying phase-1 moves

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
  if (nodes > NODE_BUDGET) {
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
    }
  }
}

function phase1DFS(tw, fl, sl, depth, maxD1, prevFace) {
  nodes++;
  if (nodes > NODE_BUDGET) {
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

function solveCube(init) {
  INIT = init;
  nodes = 0;
  aborted = false;
  bestLen = Infinity;
  bestMoves = [];
  P2CACHE = new Map();
  P2CAP = 18;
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
  // Safety net: if nothing was found (should not happen), allow deeper search
  // with a much larger budget. Still node-count based, hence deterministic.
  if (bestMoves.length === 0) {
    NODE_BUDGET *= 10;
    nodes = 0;
    aborted = false;
    P2CAP = 20;
    for (let d1 = d1LB; d1 <= 14; d1++) {
      p1Moves = [];
      phase1DFS(tw0, fl0, sl0, 0, d1, -1);
      if (aborted) break;
      if (bestLen <= d1 + 1) break;
    }
  }
  return { moves: bestMoves, nodes };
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
    ({ moves } = solveCube(cube));
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  if (DEBUG) console.error(`${id}: ${moves.length} moves`);
}
