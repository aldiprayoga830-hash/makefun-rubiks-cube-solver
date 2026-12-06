// A two-phase Rubik's Cube solver (Kociemba-style coordinates and pruning
// tables, written from scratch for this entry) that hunts for SHORT solutions:
// the scrambles in this contest are only 16-18 moves, so the search deepens on
// total solution length, also tries the inverse cube, and spends a fixed node
// budget per cube (never the clock), which keeps both executions identical.
//
// I/O mirrors the kit's starter: MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR stand
// in for /input and /output locally; each <id>/cube.txt holds the 54-letter
// facelet string and each answer goes to <id>/solution.txt.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model. Corners: URF UFL ULB UBR DFR DFL DLB DBR (0..7).
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A cubie cube is four arrays: cp/co (8) and ep/eo (12). Applying move m to
// cube c composes on the right: cp'[i] = c.cp[m.cp[i]], orientations add.
// ---------------------------------------------------------------------------
const FACE_NAME = ['U', 'R', 'F', 'D', 'L', 'B'];
const MOVE_NAME = [];
for (let f = 0; f < 6; f++)
  for (let p = 0; p < 3; p++)
    MOVE_NAME.push(FACE_NAME[f] + (p === 1 ? '2' : p === 2 ? "'" : ''));
// Move index = face * 3 + power, power 0 = quarter, 1 = half, 2 = three-quarter.
const moveFace = (m) => (m / 3) | 0;
const moveAxis = (m) => moveFace(m) % 3; // U/D = 0, R/L = 1, F/B = 2

// The six quarter turns as cubie cubes (the cube's own definition).
const QUARTER = [
  { // U
    cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // R
    cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // F
    cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
    eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  },
  { // D
    cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // L
    cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  { // B
    cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
    eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
  },
];

function compose(a, b) {
  // Returns a * b (apply a, then b) as fresh arrays.
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves as cubie cubes.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  const h = compose(q, q);
  MOVES.push(q, h, compose(h, q));
}
const moveInv = (m) => moveFace(m) * 3 + (2 - (m % 3));

// ---------------------------------------------------------------------------
// Facelet string -> cubie cube. Facelet order is U(0..8) R(9..17) F(18..26)
// D(27..35) L(36..44) B(45..53). Each corner/edge lists its U-or-D (for slice
// edges: F-or-B) facelet first, which fixes the orientation convention.
// ---------------------------------------------------------------------------
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLORS = [
  ['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'],
  ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B'],
];
const EDGE_COLORS = [
  ['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'], ['D', 'R'], ['D', 'F'],
  ['D', 'L'], ['D', 'B'], ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R'],
];

function fromFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELET[i].map((p) => s[p]);
    // orientation: slot of the U/D-coloured sticker
    let ori = 0;
    while (cols[ori] !== 'U' && cols[ori] !== 'D') ori++;
    const want = [cols[ori], cols[(ori + 1) % 3], cols[(ori + 2) % 3]];
    let cubie = -1;
    for (let j = 0; j < 8; j++)
      if (CORNER_COLORS[j][0] === want[0] && CORNER_COLORS[j][1] === want[1] && CORNER_COLORS[j][2] === want[2])
        cubie = j;
    if (cubie < 0) return null;
    cp[i] = cubie; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const cols = EDGE_FACELET[i].map((p) => s[p]);
    let cubie = -1, ori = 0;
    for (let j = 0; j < 12; j++) {
      if (EDGE_COLORS[j][0] === cols[0] && EDGE_COLORS[j][1] === cols[1]) { cubie = j; ori = 0; break; }
      if (EDGE_COLORS[j][0] === cols[1] && EDGE_COLORS[j][1] === cols[0]) { cubie = j; ori = 1; break; }
    }
    if (cubie < 0) return null;
    ep[i] = cubie; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

function invertCube(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) cp[c.cp[i]] = i;
  for (let i = 0; i < 8; i++) co[i] = (3 - c.co[cp[i]]) % 3;
  for (let i = 0; i < 12; i++) ep[c.ep[i]] = i;
  for (let i = 0; i < 12; i++) eo[i] = c.eo[ep[i]];
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. twist: corner orientations in base 3 (first 7 corners).
// flip: edge orientations in base 2 (first 11 edges). slice: the position
// set of the 4 slice edges (cubies 8..11) as a combinatorial index 0..494.
// cornerPerm / edgePerm: Lehmer codes of the corner permutation and of the
// 8 U/D edges in position order. slicePerm: Lehmer code of the slice edges
// inside the slice positions.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const Cnk = (n, k) => (k < 0 || n < k ? 0 : FACT[n] / (FACT[k] * FACT[n - k]));

function getTwist(c) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
}
function getFlip(c) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
}
function slicePositions(c) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  return pos;
}
function getSlice(c) {
  const p = slicePositions(c);
  return Cnk(p[0], 1) + Cnk(p[1], 2) + Cnk(p[2], 3) + Cnk(p[3], 4);
}
function permCode(perm) {
  let code = 0;
  for (let i = 0; i < perm.length - 1; i++) {
    let s = 0;
    for (let j = i + 1; j < perm.length; j++) if (perm[j] < perm[i]) s++;
    code = code * (perm.length - i) + s;
  }
  return code;
}
function getCornerPerm(c) { return permCode(c.cp); }
function getEdgePerm(c) { return permCode(c.ep.filter((e) => e < 8)); }
function getSlicePerm(c) { return permCode(c.ep.filter((e) => e >= 8).map((e) => e - 8)); }

// ---------------------------------------------------------------------------
// Coordinate move tables: for every coordinate value, a representative cubie
// cube is built, each of the 18 moves applied, and the new coordinate read
// back. Tables are flat: table[coord * 18 + move].
// ---------------------------------------------------------------------------
const SOLVED = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};
const SLICE_SOLVED = getSlice(SOLVED);

function permDecode(code, n) {
  const s = new Array(n).fill(0);
  let x = code;
  for (let i = n - 2; i >= 0; i--) { s[i] = x % (n - i); x = ((x - s[i]) / (n - i)) | 0; }
  const avail = Array.from({ length: n }, (_, i) => i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) perm[i] = avail.splice(s[i], 1)[0];
  return perm;
}
function sliceDecode(s) {
  const pos = [0, 0, 0, 0];
  let rem = s;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (Cnk(p + 1, k + 1) <= rem) p++;
    pos[k] = p;
    rem -= Cnk(p, k + 1);
  }
  return pos;
}
function repCube(over) {
  return {
    cp: over.cp ?? SOLVED.cp.slice(), co: over.co ?? SOLVED.co.slice(),
    ep: over.ep ?? SOLVED.ep.slice(), eo: over.eo ?? SOLVED.eo.slice(),
  };
}
function twistRep(t) {
  const co = new Array(8).fill(0);
  let x = t, sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x - co[i]) / 3; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return repCube({ co });
}
function flipRep(f) {
  const eo = new Array(12).fill(0);
  let x = f, sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = x % 2; x = (x - eo[i]) / 2; sum += eo[i]; }
  eo[11] = sum % 2;
  return repCube({ eo });
}
function sliceRep(s) {
  const pos = sliceDecode(s);
  const ep = new Array(12);
  let u = 0, v = 0;
  for (let i = 0; i < 12; i++) ep[i] = v < 4 && pos[v] === i ? 8 + v++ : u++;
  return repCube({ ep });
}

function buildMoveTable(size, rep, get) {
  const tab = new Int32Array(size * 18);
  for (let v = 0; v < size; v++) {
    const repC = rep(v);
    for (let m = 0; m < 18; m++) tab[v * 18 + m] = get(compose(repC, MOVES[m]));
  }
  return tab;
}

const twistMove = buildMoveTable(2187, twistRep, getTwist);
const flipMove = buildMoveTable(2048, flipRep, getFlip);
const sliceMove = buildMoveTable(495, sliceRep, getSlice);

// Permutation move tables, built by composing permutations directly (the
// generic builder above would allocate a cubie per cell). For the edge and
// slice permutations only the phase-2 move columns are ever read (phase 2
// never leaves its group), so the other columns are left at 0.
function buildPermMoveTable(size, n, movePerm, offset) {
  const tab = new Int32Array(size * 18);
  const p = new Array(n);
  const q = new Array(n);
  for (let v = 0; v < size; v++) {
    const dec = permDecode(v, n);
    for (let i = 0; i < n; i++) p[i] = dec[i];
    for (let m = 0; m < 18; m++) {
      const mp = movePerm(m);
      let ok = true;
      for (let i = 0; i < n; i++) {
        const from = mp[offset + i] - offset;
        if (from < 0 || from >= n) { ok = false; break; }
        q[i] = p[from];
      }
      if (ok) tab[v * 18 + m] = permCode(q);
    }
  }
  return tab;
}
const cornerPermMove = buildPermMoveTable(40320, 8, (m) => MOVES[m].cp, 0);
const edgePermMove = buildPermMoveTable(40320, 8, (m) => MOVES[m].ep, 0);
const slicePermMove = buildPermMoveTable(24, 4, (m) => MOVES[m].ep, 8);

// Moves that keep the cube inside phase 1's target group (the UD-axis
// two-phase split): U and D turns of any size, and half turns of R, F, L, B.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

// ---------------------------------------------------------------------------
// Pruning tables: exact BFS distances for coordinate pairs. Phase 1 pairs
// (twist, slice) and (flip, slice) over all 18 moves; phase 2 pairs
// (cornerPerm, slicePerm) and (edgePerm, slicePerm) over the 10 moves that
// stay inside the phase-1 group. Distances fit in a byte.
// ---------------------------------------------------------------------------
function bfsPair(sizeA, sizeB, tabA, tabB, startA, startB, moves) {
  const dist = new Int8Array(sizeA * sizeB).fill(-1);
  const queueA = new Int32Array(sizeA * sizeB);
  const queueB = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  dist[startA * sizeB + startB] = 0;
  queueA[tail] = startA;
  queueB[tail] = startB;
  tail++;
  while (head < tail) {
    const a = queueA[head];
    const b = queueB[head];
    head++;
    const d = dist[a * sizeB + b] + 1;
    const aBase = a * 18, bBase = b * 18;
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      const na = tabA[aBase + m];
      const nb = tabB[bBase + m];
      const nxt = na * sizeB + nb;
      if (dist[nxt] === -1) {
        dist[nxt] = d;
        queueA[tail] = na;
        queueB[tail] = nb;
        tail++;
      }
    }
  }
  return dist;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const pruneTwistSlice = bfsPair(2187, 495, twistMove, sliceMove, 0, SLICE_SOLVED, ALL_MOVES);
const pruneFlipSlice = bfsPair(2048, 495, flipMove, sliceMove, 0, SLICE_SOLVED, ALL_MOVES);
const pruneCornerSlice = bfsPair(40320, 24, cornerPermMove, slicePermMove, 0, 0, P2_MOVES);
const pruneEdgeSlice = bfsPair(40320, 24, edgePermMove, slicePermMove, 0, 0, P2_MOVES);

const hPhase1 = (tw, fl, sl) =>
  Math.max(pruneTwistSlice[tw * 495 + sl], pruneFlipSlice[fl * 495 + sl]);
const hPhase2 = (cp, ep, sp) =>
  Math.max(pruneCornerSlice[cp * 24 + sp], pruneEdgeSlice[ep * 24 + sp]);

// ---------------------------------------------------------------------------
// Search. Phase 1: DFS over all 18 moves, guided by the (twist|flip, slice)
// pruning tables, enumerating paths of an exact length that land in the
// phase-1 target group (orientations solved, slice edges in the slice).
// Phase 2: IDA* over the 10 in-group moves, guided by the permutation
// pruning tables. The driver raises the phase-1 length step by step and
// keeps every strictly shorter total solution it finds, so the first pass
// behaves like a classic two-phase solve and later passes shorten it.
// Move pruning in both phases: never turn the same face twice in a row;
// on one axis keep a fixed face order (opposite turns commute); and skip
// face-opposite-face sandwiches (they always have a shorter equal form).
// All limits are node counts, never the clock: the run is deterministic.
// ---------------------------------------------------------------------------
let nodes = 0;
let nodeLimit = 0;
let aborted = false;

// Phase 2: shortest in-group solution for (cpP, epP, spP) with length <=
// limit, or null. Results are optimal for their state, so they are cached.
// Each attempt is capped in nodes: a completion that exists is almost always
// found quickly, while proving that none exists within a tight limit is the
// expensive case — the cap trades a rare missed improvement for a bounded
// worst case. A capped attempt is not cached (its answer is unknown).
const p2cache = new Map();
const PHASE2_ATTEMPT_CAP = 40000;
let attemptLimit = 0;
let attemptAborted = false;
function phase2Search(cpP, epP, spP, limit) {
  const key = (cpP * 40320 + epP) * 24 + spP;
  const hit = p2cache.get(key);
  if (hit !== undefined) return hit.length <= limit ? hit : null;
  attemptLimit = nodes + PHASE2_ATTEMPT_CAP;
  attemptAborted = false;
  const path = [];
  const dfs = (cp, ep, sp, depth, bound, prevFace, prevPrevFace) => {
    if (aborted || attemptAborted) return false;
    nodes++;
    if (nodes > nodeLimit) { aborted = true; return false; }
    if (nodes > attemptLimit) { attemptAborted = true; return false; }
    if (cp === 0 && ep === 0 && sp === 0) return true;
    const h = hPhase2(cp, ep, sp);
    if (depth + h > bound) return false;
    for (let i = 0; i < P2_MOVES.length; i++) {
      const m = P2_MOVES[i];
      const f = moveFace(m);
      if (f === prevFace) continue;
      if (prevFace >= 0 && moveAxis(m) === (prevFace % 3) && f < prevFace) continue;
      if (f === prevPrevFace && prevFace >= 0 && moveAxis(m) === (prevFace % 3)) continue;
      path.push(m);
      if (dfs(cornerPermMove[cp * 18 + m], edgePermMove[ep * 18 + m],
              slicePermMove[sp * 18 + m], depth + 1, bound, f, prevFace))
        return true;
      path.pop();
      if (aborted || attemptAborted) return false;
    }
    return false;
  };
  const h0 = hPhase2(cpP, epP, spP);
  for (let bound = h0; bound <= limit; bound++) {
    path.length = 0;
    if (dfs(cpP, epP, spP, 0, bound, -1, -1)) {
      const sol = path.slice();
      if (p2cache.size < 400000) p2cache.set(key, sol);
      return sol;
    }
    if (aborted || attemptAborted) return null;
  }
  return null;
}

// Phase 1 + driver. Phase 1 runs purely on coordinates (tw, fl, sl); the
// cubie state is only reconstructed by replaying the path when a G1 node is
// reached, which keeps the hot loop free of state copying.
function solveTwoPhase(cubie, budget, maxTotal) {
  nodes = 0;
  nodeLimit = budget;
  aborted = false;
  p2cache.clear();
  const tw0 = getTwist(cubie), fl0 = getFlip(cubie), sl0 = getSlice(cubie);
  let best = null;
  let bestLen = maxTotal + 1; // solutions must be strictly shorter than this
  const path = [];

  const dfs1 = (tw, fl, sl, depth, d1, prevFace, prevPrevFace) => {
    if (aborted) return;
    nodes++;
    if (nodes > nodeLimit) { aborted = true; return; }
    if (depth === d1) {
      if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
        let st = cubie;
        for (const m of path) st = compose(st, MOVES[m]);
        const cpP = getCornerPerm(st), epP = getEdgePerm(st), spP = getSlicePerm(st);
        if (d1 + hPhase2(cpP, epP, spP) < bestLen) {
          const sol2 = phase2Search(cpP, epP, spP, bestLen - d1 - 1);
          if (sol2 !== null) {
            best = path.concat(sol2);
            bestLen = best.length;
          }
        }
      }
      return;
    }
    if (depth + hPhase1(tw, fl, sl) > d1) return;
    for (let m = 0; m < 18; m++) {
      const f = moveFace(m);
      if (f === prevFace) continue;
      if (prevFace >= 0 && moveAxis(m) === (prevFace % 3) && f < prevFace) continue;
      if (f === prevPrevFace && prevFace >= 0 && moveAxis(m) === (prevFace % 3)) continue;
      path.push(m);
      dfs1(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m],
           depth + 1, d1, f, prevFace);
      path.pop();
      if (aborted) return;
    }
  };

  const lb = hPhase1(tw0, fl0, sl0);
  for (let d1 = lb; d1 < bestLen && !aborted; d1++) {
    dfs1(tw0, fl0, sl0, 0, d1, -1, -1);
  }
  return best;
}

// Solve one cube: try the cube and its inverse, keep the shorter answer.
// Budgets are node counts split across the attempts; a final generous pass
// with only the length cap guarantees an answer even for a stubborn cube.
function solveCube(cubie, budget) {
  if (getTwist(cubie) === 0 && getFlip(cubie) === 0 && getSlice(cubie) === SLICE_SOLVED &&
      getCornerPerm(cubie) === 0 && getEdgePerm(cubie) === 0 && getSlicePerm(cubie) === 0)
    return [];
  // The cube itself gets the larger share; the inverse cube only has to beat
  // the incumbent, so it runs with a tighter length cap and a smaller budget,
  // and is skipped entirely once the incumbent is already short.
  let best = solveTwoPhase(cubie, ((budget * 3) / 5) | 0, 22);
  if (!best || best.length > 19) {
    const inv = invertCube(cubie);
    const bestInv = solveTwoPhase(inv, ((budget * 2) / 5) | 0, best ? best.length - 1 : 22);
    if (bestInv) {
      const back = bestInv.slice().reverse().map(moveInv);
      if (!best || back.length < best.length) best = back;
    }
  }
  if (!best) best = solveTwoPhase(cubie, budget, 24);
  return best ?? [];
}

// ---------------------------------------------------------------------------
// Main: read every instance, solve, write its solution.txt.
// ---------------------------------------------------------------------------
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const NODE_BUDGET_PER_CUBE = 4000000;
for (const id of readdirSync(INPUT_DIR).sort()) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cubie = facelets.length === 54 ? fromFacelets(facelets) : null;
  const solution = cubie ? solveCube(cubie, NODE_BUDGET_PER_CUBE) : [];
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'),
    solution.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
