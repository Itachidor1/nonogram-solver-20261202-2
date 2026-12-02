// Nonogram solver, entry 2 — make.fun nonogram-solver-01-run-20261202.
// Fresh build: exact line solving (forward/backward DP), full probing, then
// depth-first search with placement-count branching and seeded restarts.
// Deterministic: every choice comes from a seeded PRNG and every budget is a
// work count, never the wall clock. No Math.random, no Date, no env variation.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------- deterministic PRNG (mulberry32) ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------- puzzle ----------
interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
  text: string;
}

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
    text,
  };
}

// ---------- line solving: one line, exact ----------
// Scratch buffers reused across calls (single-threaded, sequential use only).
let scratchLen = 0;
let scEmptyBefore = new Int32Array(0);
let scFilledBefore = new Int32Array(0);
let scFwd = new Uint8Array(0);
let scBwd = new Uint8Array(0);
let scCanEmpty = new Uint8Array(0);
let scFillMark = new Int32Array(0);

function ensureScratch(L: number, k: number): void {
  if (L > scratchLen) {
    scratchLen = L;
    scEmptyBefore = new Int32Array(L + 1);
    scFilledBefore = new Int32Array(L + 1);
    scFwd = new Uint8Array((k + 1) * (L + 1) + 64);
    scBwd = new Uint8Array((k + 1) * (L + 2) + 64);
    scCanEmpty = new Uint8Array(L);
    scFillMark = new Int32Array(L + 1);
  } else if ((k + 1) * (L + 1) > scFwd.length || (k + 1) * (L + 2) > scBwd.length) {
    scFwd = new Uint8Array((k + 1) * (L + 1) + 64);
    scBwd = new Uint8Array((k + 1) * (L + 2) + 64);
  }
}

/** Exact line solve: writes the cells every valid placement agrees on into `out`. False on contradiction. */
function solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
  const L = line.length;
  const k = clue.length;
  ensureScratch(L, k);
  const emptyBefore = scEmptyBefore;
  const filledBefore = scFilledBefore;
  // The DP loops never write the boundary cells fwd[j*W1+0] / bwd[j*W2+L];
  // the scratch is reused across calls, so zero it first (the kit allocates
  // fresh arrays per call, which is what makes those cells 0 there).
  scFwd.fill(0);
  scBwd.fill(0);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const W1 = L + 1;
  const fwd = scFwd;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      const s = i - len;
      if (!ok && s >= 0 && noEmpty(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  const bwd = scBwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && noEmpty(i, e)) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  const canEmpty = scCanEmpty;
  const fillMark = scFillMark;
  canEmpty.fill(0);
  fillMark.fill(0);
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c]!;
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

// ---------- placement counting (for branching + sampling) ----------
const COUNT_CAP = 1e12;

interface LineCounts {
  total: number;
  fillCount: Float64Array;
  f: Float64Array;
  b: Float64Array;
  W1: number;
  W2: number;
}

/** Count placements of `clue` on `line` (capped) and per-cell fill counts. */
function lineCounts(line: Int8Array, clue: number[]): LineCounts {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
  const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;
  const W1 = L + 1;
  const f = new Float64Array((k + 1) * W1);
  for (let i = 0; i <= L; i++) f[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let v = line[i - 1] !== FILLED ? f[base + i - 1]! : 0;
      const s = i - len;
      if (s >= 0 && noEmpty(s, i)) {
        if (j === 1) v += f[s]!;
        else if (s >= 1 && line[s - 1] !== FILLED) v += f[prev + s - 1]!;
      }
      f[base + i] = Math.min(v, COUNT_CAP);
    }
  }
  const W2 = L + 2;
  const b = new Float64Array((k + 1) * W2);
  for (let i = 0; i <= L; i++) b[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let v = line[i] !== FILLED ? b[base + i + 1]! : 0;
      const e = i + len;
      if (e <= L && noEmpty(i, e)) {
        if (j === k - 1) v += b[k * W2 + e]!;
        else if (e < L && line[e] !== FILLED) v += b[next + e + 1]!;
      }
      b[base + i] = Math.min(v, COUNT_CAP);
    }
  }
  const total = f[k * W1 + L]!;
  const fillCount = new Float64Array(L);
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let s = 0; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      const left =
        j === 0
          ? noFilled(0, s)
            ? 1
            : 0
          : s >= 1 && line[s - 1] !== FILLED
            ? f[j * W1 + s - 1]!
            : 0;
      if (left === 0) continue;
      const e = s + len;
      const right =
        j === k - 1
          ? noFilled(e, L)
            ? 1
            : 0
          : e < L && line[e] !== FILLED
            ? b[(j + 1) * W2 + e + 1]!
            : 0;
      if (right === 0) continue;
      const ways = Math.min(left * right, COUNT_CAP);
      for (let c = s; c < e; c++) fillCount[c] = Math.min(fillCount[c]! + ways, COUNT_CAP);
    }
  }
  return { total, fillCount, f, b, W1, W2 };
}

// ---------- whole-grid line solving to a fixed point ----------
type SolveStatus = 'solved' | 'stuck' | 'contradiction';

function verifyGrid(p: Puzzle, grid: Int8Array): boolean {
  const { width: W, height: H } = p;
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    const cells = grid.subarray(y * W, (y + 1) * W);
    const blocks: number[] = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (cells[x] === FILLED) run++;
      else if (run > 0) {
        blocks.push(run);
        run = 0;
      }
    }
    if (run > 0) blocks.push(run);
    if (!same(blocks, p.rows[y]!)) return false;
  }
  for (let x = 0; x < W; x++) {
    const blocks: number[] = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) {
        blocks.push(run);
        run = 0;
      }
    }
    if (run > 0) blocks.push(run);
    if (!same(blocks, p.cols[x]!)) return false;
  }
  return true;
}

function lineSolve(
  p: Puzzle,
  grid: Int8Array,
  budget: number,
  dirtyRows: Uint8Array | null = null,
  dirtyCols: Uint8Array | null = null,
): { status: SolveStatus; work: number } {
  const { width: W, height: H } = p;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  let work = 0;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x]!;
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(rowBuf, p.rows[y]!, rowOut)) return { status: 'contradiction', work };
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x]!;
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x]!;
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work > budget) return { status: 'stuck', work };
      if (!solveLine(colBuf, p.cols[x]!, colOut)) return { status: 'contradiction', work };
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y]!;
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
  return { status: verifyGrid(p, grid) ? 'solved' : 'contradiction', work };
}

// ---------- full probing ----------
function probe(p: Puzzle, grid: Int8Array, budget: number): { status: SolveStatus; work: number } {
  const { width: W, height: H } = p;
  let work = 0;
  let r = lineSolve(p, grid, budget);
  work += r.work;
  if (r.status !== 'stuck' || work > budget) return { status: r.status, work };
  const trial = (cell: number, value: number, left: number): { grid: Int8Array; status: SolveStatus; work: number } => {
    const g = grid.slice();
    g[cell] = value;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[((cell / W) | 0)] = 1;
    dc[cell % W] = 1;
    const rr = lineSolve(p, g, left, dr, dc);
    return { grid: g, status: rr.status, work: rr.work };
  };
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      const a = trial(cell, FILLED, budget - work);
      work += a.work;
      if (a.status === 'solved') {
        grid.set(a.grid);
        return { status: 'solved', work };
      }
      const b = trial(cell, EMPTY, budget - work);
      work += b.work;
      if (work > budget) return { status: 'stuck', work };
      if (a.status === 'contradiction' && b.status === 'contradiction') return { status: 'contradiction', work };
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i]!;
            changed = true;
          }
        }
        if (changed) {
          r = lineSolve(p, grid, budget - work);
          work += r.work;
          if (r.status !== 'stuck') return { status: r.status, work };
        }
      }
      if (changed) moved = true;
    }
  }
  return { status: 'stuck', work };
}

// ---------- DFS with placement-count branching + seeded restarts ----------
function countUnknown(grid: Int8Array): number {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) n++;
  return n;
}

function dfs(
  p: Puzzle,
  start: Int8Array,
  budget: number,
  rng: () => number,
): { status: 'solved' | 'exhausted' | 'out'; grid: Int8Array | null; work: number; nodes: number } {
  const { width: W, height: H } = p;
  let work = 0;
  let nodes = 0;
  let out = false;
  const rowBuf = new Int8Array(W);
  const colBuf = new Int8Array(H);

  const visit = (grid: Int8Array): Int8Array | null => {
    if (out) return null;
    nodes++;
    const r = lineSolve(p, grid, budget - work);
    work += r.work;
    if (work > budget) {
      out = true;
      return null;
    }
    if (r.status === 'contradiction') return null;
    if (r.status === 'solved') return grid;
    // Branch: line (row/col) with the fewest unknown cells; within it, the
    // unknown cell whose fill ratio is closest to 1/2 (most informative).
    let bestCell = -1;
    let bestFillRatio = 0.5;
    // First pass: fewest unknowns per line.
    let minUnknown = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < minUnknown) minUnknown = n;
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n < minUnknown) minUnknown = n;
    }
    // Second pass: among lines with minUnknown unknowns, pick the cell with
    // fill ratio closest to 1/2 (random tie-break among near-best).
    const candidates: { cell: number; ratio: number; score: number }[] = [];
    const evalLine = (isRow: boolean, idx: number): void => {
      const L = isRow ? W : H;
      const clue = isRow ? p.rows[idx]! : p.cols[idx]!;
      let n = 0;
      for (let i = 0; i < L; i++) {
        const v = isRow ? grid[idx * W + i]! : grid[i * W + idx]!;
        if (v === UNKNOWN) n++;
      }
      if (n !== minUnknown) return;
      const buf = isRow ? rowBuf : colBuf;
      for (let i = 0; i < L; i++) buf[i] = isRow ? grid[idx * W + i]! : grid[i * W + idx]!;
      const { total, fillCount } = lineCounts(buf, clue);
      if (total === 0) return;
      for (let i = 0; i < L; i++) {
        if (buf[i] !== UNKNOWN) continue;
        const ratio = fillCount[i]! / total;
        const score = Math.abs(ratio - 0.5);
        const cell = isRow ? idx * W + i : i * W + idx;
        candidates.push({ cell, ratio, score });
      }
    };
    for (let y = 0; y < H; y++) evalLine(true, y);
    for (let x = 0; x < W; x++) evalLine(false, x);
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.score - b.score);
    const top = candidates.slice(0, Math.min(3, candidates.length));
    const pick = top[(rng() * top.length) | 0]!;
    bestCell = pick.cell;
    bestFillRatio = pick.ratio;
    // Value order: majority first, occasionally flipped (seeded).
    let firstVal = bestFillRatio >= 0.5 ? FILLED : EMPTY;
    if (rng() < 0.2) firstVal = firstVal === FILLED ? EMPTY : FILLED;
    const secondVal = firstVal === FILLED ? EMPTY : FILLED;
    for (const v of [firstVal, secondVal]) {
      const g = grid.slice();
      g[bestCell] = v;
      const sol = visit(g);
      if (sol) return sol;
      if (out) return null;
    }
    return null;
  };

  const sol = visit(start.slice());
  return { status: sol ? 'solved' : out ? 'out' : 'exhausted', grid: sol, work, nodes };
}

// ---------- simulated annealing: rows always valid, columns are the cost ----------
// A row's placement is its block starts. A move shifts one block by one cell,
// jumps a block, or resamples a whole row. Cost of a column = the minimum
// number of cell flips that would make it satisfy its clue (0 exactly when it
// matches). All randomness is seeded; the budget is a move count, never the clock.

// Scratch for the min-flips DP (reused across calls).
let flipOnes = new Int32Array(0);
let flipF = new Int32Array(0);
let flipH = 0;

function columnCost(grid: Int8Array, p: Puzzle, x: number): number {
  const { width: W, height: H } = p;
  const clue = p.cols[x]!;
  const k = clue.length;
  if (H > flipH || (k + 1) * (H + 1) > flipF.length) {
    flipH = Math.max(flipH, H);
    flipOnes = new Int32Array(flipH + 1);
    flipF = new Int32Array((k + 1) * (H + 1) + 64);
  }
  const ones = flipOnes;
  const f = flipF;
  for (let y = 0; y < H; y++) ones[y + 1] = ones[y]! + (grid[y * W + x] === FILLED ? 1 : 0);
  const W1 = H + 1;
  for (let i = 0; i <= H; i++) f[i] = ones[i]!;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= H; i++) {
      let best = f[base + i - 1]! + (grid[(i - 1) * W + x] === FILLED ? 1 : 0);
      const s = i - len;
      if (s >= 0) {
        const fillCost = len - (ones[i]! - ones[s]!);
        if (j === 1) {
          const v = f[s]! + fillCost;
          if (v < best) best = v;
        } else if (s >= 1) {
          const v = f[prev + s - 1]! + (grid[(s - 1) * W + x] === FILLED ? 1 : 0) + fillCost;
          if (v < best) best = v;
        }
      }
      f[base + i] = best;
    }
  }
  return f[k * W1 + H]!;
}

/** Sample one valid placement (block starts) for a row, weighted by placement counts. */
function sampleRowPlacement(line: Int8Array, clue: number[], rng: () => number): number[] {
  const L = line.length;
  const k = clue.length;
  const starts: number[] = [];
  if (k === 0) return starts;
  const { f, b, W1, W2 } = lineCounts(line, clue);
  const emptyBefore = new Int32Array(L + 1);
  const filledBefore = new Int32Array(L + 1);
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, bnd: number): boolean => emptyBefore[bnd]! - emptyBefore[a]! === 0;
  const noFilled = (a: number, bnd: number): boolean => filledBefore[bnd]! - filledBefore[a]! === 0;
  let pos = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    // Candidate starts with weights.
    let totalW = 0;
    const cands: { s: number; w: number }[] = [];
    for (let s = pos; s + len <= L; s++) {
      if (!noEmpty(s, s + len)) continue;
      if (j > 0 && line[s - 1] === FILLED) continue;
      if (j < k - 1 && (s + len >= L || line[s + len] === FILLED)) continue;
      const left = j === 0 ? (noFilled(0, s) ? 1 : 0) : f[j * W1 + s - 1]!;
      if (left === 0) continue;
      const e = s + len;
      const right = j === k - 1 ? (noFilled(e, L) ? 1 : 0) : b[(j + 1) * W2 + e + 1]!;
      if (right === 0) continue;
      const w = Math.min(left * right, COUNT_CAP);
      cands.push({ s, w });
      totalW += w;
    }
    if (cands.length === 0) return starts; // Should not happen on a consistent row.
    let r = rng() * totalW;
    let chosen = cands[cands.length - 1]!.s;
    for (const c of cands) {
      r -= c.w;
      if (r <= 0) {
        chosen = c.s;
        break;
      }
    }
    starts.push(chosen);
    pos = chosen + len + 1;
  }
  return starts;
}

function anneal(
  p: Puzzle,
  base: Int8Array,
  seed: number,
  moveBudget: number,
): { solved: boolean; grid: Int8Array; cost: number; moves: number } {
  const { width: W, height: H } = p;
  const rng = mulberry32(seed);
  const grid = new Int8Array(W * H);
  const starts: number[][] = [];
  const movable: number[] = [];
  // Initial state: one sampled valid placement per row, honouring fixed cells.
  for (let y = 0; y < H; y++) {
    const line = base.subarray(y * W, (y + 1) * W);
    const st = sampleRowPlacement(line, p.rows[y]!, rng);
    starts.push(st);
    for (let x = 0; x < W; x++) grid[y * W + x] = EMPTY;
    for (let j = 0; j < st.length; j++) {
      const len = p.rows[y]![j]!;
      for (let x = st[j]!; x < st[j]! + len; x++) grid[y * W + x] = FILLED;
    }
    if (lineCounts(line, p.rows[y]!).total > 1) movable.push(y);
  }
  const colCost = new Float64Array(W);
  let totalCost = 0;
  for (let x = 0; x < W; x++) {
    colCost[x] = columnCost(grid, p, x);
    totalCost += colCost[x]!;
  }
  let bestCost = totalCost;
  let bestGrid = grid.slice();
  if (totalCost === 0 && verifyGrid(p, grid)) return { solved: true, grid, cost: 0, moves: 0 };
  const T0 = 1.5;
  const T1 = 0.01;
  const logRatio = Math.log(T1 / T0);
  let stuck = 0;
  const STUCK_LIMIT = 60000;
  let moves = 0;
  // Row pattern scratch (0 empty / 1 filled) for move generation.
  const oldPat = new Uint8Array(W);
  const newPat = new Uint8Array(W);
  const changedXs: number[] = [];
  // Propose a new placement for row y: shift (prob .65), jump (prob .33),
  // or full resample (prob .02). Returns false when no move is possible.
  const propose = (y: number, out: number[]): boolean => {
    const st = starts[y]!;
    const clue = p.rows[y]!;
    const roll = rng();
    if (roll < 0.03) {
      const line = base.subarray(y * W, (y + 1) * W);
      const ns = sampleRowPlacement(line, clue, rng);
      for (let j = 0; j < ns.length; j++) out[j] = ns[j]!;
      return ns.length === st.length;
    }
    if (st.length === 0) return false;
    for (let j = 0; j < st.length; j++) out[j] = st[j]!;
    const j = (rng() * st.length) | 0;
    const len = clue[j]!;
    const s = st[j]!;
    const line = base.subarray(y * W, (y + 1) * W);
    const prevEnd = j > 0 ? st[j - 1]! + clue[j - 1]! : 0;
    const nextStart = j < st.length - 1 ? st[j + 1]! : W;
    if (roll < 0.9) {
      // Shift by one cell.
      const dir = rng() < 0.5 ? -1 : 1;
      const ns = s + dir;
      if (ns < prevEnd + (j > 0 ? 1 : 0) || ns + len > nextStart - (j < st.length - 1 ? 1 : 0)) return false;
      if (dir === 1 && (ns + len > W || base[y * W + s + len] === EMPTY || base[y * W + s] === FILLED)) return false;
      if (dir === -1 && (ns < 0 || base[y * W + s - 1] === EMPTY || base[y * W + s + len - 1] === FILLED)) return false;
      out[j] = ns;
      return true;
    }
    // Jump: any other valid start for this block.
    const lo = j > 0 ? prevEnd + 1 : 0;
    const hi = j < st.length - 1 ? nextStart - 1 - len : W - len;
    if (hi < lo) return false;
    const cands: number[] = [];
    for (let ns = lo; ns <= hi; ns++) {
      if (ns === s) continue;
      let ok = true;
      for (let x = ns; x < ns + len; x++) if (base[y * W + x] === EMPTY) { ok = false; break; }
      if (!ok) continue;
      // Vacated cells must be emptiable (not fixed filled).
      for (let x = s; x < s + len; x++) {
        if (x < ns || x >= ns + len) {
          if (base[y * W + x] === FILLED) { ok = false; break; }
        }
      }
      if (ok) cands.push(ns);
    }
    if (cands.length === 0) return false;
    out[j] = cands[(rng() * cands.length) | 0]!;
    void line;
    return true;
  };
  const propStarts: number[] = [];
  for (; moves < moveBudget; moves++) {
    const t = T0 * Math.exp((logRatio * moves) / moveBudget);
    if (stuck >= STUCK_LIMIT) {
      // Kick: resample a few random rows wholesale, then recompute all column costs.
      for (let n = 0; n < 3; n++) {
        const y = movable[(rng() * movable.length) | 0]!;
        const line = base.subarray(y * W, (y + 1) * W);
        const st = sampleRowPlacement(line, p.rows[y]!, rng);
        starts[y] = st;
        for (let x = 0; x < W; x++) grid[y * W + x] = EMPTY;
        for (let j = 0; j < st.length; j++) {
          const len = p.rows[y]![j]!;
          for (let x = st[j]!; x < st[j]! + len; x++) grid[y * W + x] = FILLED;
        }
      }
      totalCost = 0;
      for (let x = 0; x < W; x++) {
        colCost[x] = columnCost(grid, p, x);
        totalCost += colCost[x]!;
      }
      stuck = 0;
      if (totalCost === 0 && verifyGrid(p, grid)) return { solved: true, grid, cost: 0, moves };
      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestGrid = grid.slice();
      }
      continue;
    }
    if (movable.length === 0) break;
    const y = movable[(rng() * movable.length) | 0]!;
    const st = starts[y]!;
    if (st.length === 0) continue;
    for (let j = 0; j < st.length; j++) propStarts[j] = st[j]!;
    if (!propose(y, propStarts)) continue;
    // Build old/new row patterns and the changed columns.
    oldPat.fill(0);
    newPat.fill(0);
    for (let j = 0; j < st.length; j++) {
      const len = p.rows[y]![j]!;
      for (let x = st[j]!; x < st[j]! + len; x++) oldPat[x] = 1;
    }
    for (let j = 0; j < propStarts.length; j++) {
      const len = p.rows[y]![j]!;
      for (let x = propStarts[j]!; x < propStarts[j]! + len; x++) newPat[x] = 1;
    }
    changedXs.length = 0;
    for (let x = 0; x < W; x++) if (oldPat[x] !== newPat[x]) changedXs.push(x);
    if (changedXs.length === 0) continue;
    // Apply tentatively and recompute affected columns.
    const oldCosts: number[] = [];
    for (const x of changedXs) {
      oldCosts.push(colCost[x]!);
      grid[y * W + x] = newPat[x] === 1 ? FILLED : EMPTY;
    }
    let delta = 0;
    for (let i = 0; i < changedXs.length; i++) {
      const x = changedXs[i]!;
      const nc = columnCost(grid, p, x);
      delta += nc - oldCosts[i]!;
      colCost[x] = nc;
    }
    const accept = delta <= 0 || rng() < Math.exp(-delta / t);
    if (accept) {
      totalCost += delta;
      for (let j = 0; j < st.length; j++) st[j] = propStarts[j]!;
      if (totalCost < bestCost) {
        bestCost = totalCost;
        bestGrid = grid.slice();
        stuck = 0;
      } else {
        stuck++;
      }
      if (totalCost === 0) {
        if (verifyGrid(p, grid)) return { solved: true, grid, cost: 0, moves: moves + 1 };
        totalCost = 0;
        for (let x = 0; x < W; x++) {
          colCost[x] = columnCost(grid, p, x);
          totalCost += colCost[x]!;
        }
      }
    } else {
      for (let i = 0; i < changedXs.length; i++) {
        const x = changedXs[i]!;
        grid[y * W + x] = oldPat[x] === 1 ? FILLED : EMPTY;
        colCost[x] = oldCosts[i]!;
      }
      stuck++;
    }
  }
  return { solved: false, grid: bestGrid, cost: bestCost, moves };
}

// ---------- per-puzzle driver ----------
const PROBE_BUDGET = 100000;
const DFS_BUDGET = 250000;
const DFS_RESTARTS = 3;
const SA_MOVES = 40000;
const SA_RESTARTS = 1;

function solvePuzzle(p: Puzzle): { grid: Int8Array; solved: boolean; info: string } {
  const seed = hashSeed(p.text);
  const grid = new Int8Array(p.width * p.height);
  const pr = probe(p, grid, PROBE_BUDGET);
  if (pr.status === 'solved') return { grid, solved: true, info: `probe solved work=${pr.work}` };
  if (pr.status === 'contradiction') return { grid, solved: false, info: `probe contradiction work=${pr.work}` };
  const unknown = countUnknown(grid);
  let info = `probe stuck work=${pr.work} unknown=${unknown}`;
  if (unknown <= 600) {
    for (let attempt = 0; attempt < DFS_RESTARTS; attempt++) {
      const rng = mulberry32((seed ^ (0x9e3779b9 * (attempt + 1))) >>> 0);
      const d = dfs(p, grid, DFS_BUDGET, rng);
      info += ` dfs${attempt}: ${d.status} nodes=${d.nodes} work=${d.work}`;
      if (d.status === 'solved' && d.grid) return { grid: d.grid, solved: true, info };
      if (d.status === 'exhausted') break;
    }
  }
  // Large / stubborn puzzles: simulated annealing over row placements.
  for (let attempt = 0; attempt < SA_RESTARTS; attempt++) {
    const a = anneal(p, grid, (seed ^ (0x51ed270b * (attempt + 1))) >>> 0, SA_MOVES);
    info += ` sa${attempt}: ${a.solved ? 'solved' : 'cost=' + a.cost} moves=${a.moves}`;
    if (a.solved) return { grid: a.grid, solved: true, info };
    // Keep the best SA grid as the answer if nothing else solves it.
    if (attempt === SA_RESTARTS - 1) return { grid: a.grid, solved: false, info };
  }
  return { grid, solved: false, info };
}

// ---------- main ----------
function gridText(p: Puzzle, grid: Int8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const ids = readdirSync(INPUT_DIR).sort();
for (const id of ids) {
  const text = readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8');
  const p = readPuzzle(text);
  const { grid, solved, info } = solvePuzzle(p);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(p, grid));
  // Diagnostics on stderr (never into the output files).
  console.error(`${id} ${p.width}x${p.height} solved=${solved} ${info}`);
}
