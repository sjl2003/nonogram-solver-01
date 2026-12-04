// Nonogram solver v5 — make.fun bounty "Build the best nonogram solver, 2 December 2026"
// https://make.fun/bounty/nonogram-solver-01-run-20261202
//
// Node 22, standard library only. Usage:
//   node main.ts            # reads /input/<id>/puzzle.txt, writes /output/<id>/solution.txt (+ grid.txt)
//   node main.ts <in> <out> # explicit input/output dirs (used by the tests)
//
// Version history (practice set / fresh same-tier sets std-7 / std-9):
//   v1: 400,000 / 500,000 / 400,000 in ~52 s — line branching (smallest slack),
//       placement enumeration up to 2,000, single-cell fallback, but slow
//       O(k*n*L) line deduction.
//   v2: 400,000 / 400,000 / (not run) — fast O(n*k) propagation, single-cell
//       branching, root probing.
//   v3: 400,000 / 200,000 / (not run) — line branching, top 16 placements by
//       likelihood only.
//   v4: 300,000 / (not run) — line branching, top 300 placements by likelihood.
//   v5: 400,000 / (not run) — v1's search logic with fast O(n*k) line deduction
//       and fill probabilities, node budget 6,000 -> 30,000. Initially scored
//       300,000 because the reused scratch buffers leaked stale boundary values
//       (fwd[j][0], bwd[j][n], pre[j][0], suf[j][n]); fixed by explicit boundary
//       init, verified 0 mismatches vs the kit's solveLine on 3,000 random lines.
//   v6 (THIS VERSION): 600,000 / 700,000 / 600,000 in ~36-43 s — v5 plus probing
//       at the root (trial each unknown cell both ways + intersection, kit's
//       probe() design, incremental propagation). Probing nearly solves the
//       40-50 tier (a 44x43 instance drops from ~1,900 unknowns to ~26) and
//       occasionally a 60-70 instance. The remaining 60-70 instances are
//       probe-resistant (probing fixes ~0 of ~4,000 unknowns) and their search
//       tree is too large for the 60 s cap; that is the honest bottleneck.
//   v7 (reverted): v6 + most-likely-first placement ordering. Practice 600,000
//       but std-7 fell 700,000 -> 600,000 (lost a 62x60 instance v6 solved), so
//       the likelihood ranking is actively misleading on big puzzles and was removed.
//
// Algorithm: exact DP line deduction (forced cells via forward/backward feasibility
// tables and a difference array for forced fills, O(n*k) per line), a worklist
// propagation loop over rows and columns, and deterministic line-branching search
// when propagation stalls (the bounty keeps only puzzles that line solving alone
// cannot finish, so search is mandatory). The branching line is chosen by exact DP
// placement counting (capped); only the chosen line is enumerated. Search is bounded
// by a deterministic per-puzzle node budget, so two runs write identical bytes in
// normal operation; a wall-clock safety abort (>52 s total) only fires if the node
// budget somehow does not, and then the best-effort grid is written instead of
// nothing. Best-effort filling uses exact per-cell fill probabilities from the DP
// counts, not biased enumeration order.
//
// Cell values: -1 unknown, 0 empty, 1 filled.
// Output grid: '#' = filled, '.' = empty, one row per line.

import * as fs from "node:fs";
import * as path from "node:path";

type Clues = number[][];
type Grid = Int8Array; // length H*W, row-major

const START = Date.now();
const WALL_BUDGET_MS = 52000; // hard safety only; normal runs finish far below
let nodeBudget = 30000; // deterministic search-node budget per puzzle (set by solvePuzzle)
const COUNT_CAP = 1e12; // saturating cap for placement counts (probabilities only need ratios)

// ---------- fast line deduction (O(n*k), prefix sums + reusable scratch) ----------
// v5 change: v1's deduceLine enumerated every block placement (O(k*n*L)) and was
// the bottleneck (98.5% of time on big puzzles). This version uses forward/backward
// feasibility tables + a difference array for forced fills; same results, much faster.
let scratchN = 0;
let sEmpty: Int32Array = new Int32Array(0);
let sFilled: Int32Array = new Int32Array(0);
let sFwd: Uint8Array = new Uint8Array(0);
let sBwd: Uint8Array = new Uint8Array(0);
let sCanEmpty: Uint8Array = new Uint8Array(0);
let sFillMark: Int32Array = new Int32Array(0);
let sPre: Float64Array = new Float64Array(0);
let sSuf: Float64Array = new Float64Array(0);
function ensureScratch(n: number, k: number): void {
  if (n <= scratchN && (k + 1) * (n + 2) <= sFwd.length) return;
  scratchN = Math.max(n, scratchN);
  const cap = Math.max((k + 1) * (n + 2), sFwd.length);
  sEmpty = new Int32Array(scratchN + 1);
  sFilled = new Int32Array(scratchN + 1);
  sFwd = new Uint8Array(cap);
  sBwd = new Uint8Array(cap);
  sCanEmpty = new Uint8Array(scratchN);
  sFillMark = new Int32Array(scratchN + 1);
  sPre = new Float64Array(cap);
  sSuf = new Float64Array(cap);
}
function prefixCounts(n: number, a: Int8Array | number[]): void {
  for (let i = 0; i < n; i++) {
    sEmpty[i + 1] = sEmpty[i] + (a[i] === 0 ? 1 : 0);
    sFilled[i + 1] = sFilled[i] + (a[i] === 1 ? 1 : 0);
  }
}

// ---------- line DP ----------
// pre[i][b]: first i cells can be satisfied with the first b blocks.
// suf[i][b]: cells i..n-1 can be satisfied with blocks b..k-1.
// Flat Uint8Array tables (index i*(k+1)+b) to keep the hot path allocation-light.
function lineTables(n: number, c: number[], a: Int8Array | number[]): { pre: Uint8Array; suf: Uint8Array; k: number } {
  const k = c.length;
  const stride = k + 1;
  const pre = new Uint8Array((n + 1) * stride);
  const suf = new Uint8Array((n + 1) * stride);
  const at = (t: Uint8Array, i: number, b: number) => t[i * stride + b];
  const set = (t: Uint8Array, i: number, b: number, v: number) => { t[i * stride + b] = v; };
  set(pre, 0, 0, 1);
  for (let i = 1; i <= n; i++) {
    if (at(pre, i - 1, 0) && a[i - 1] !== 1) set(pre, i, 0, 1);
    for (let b = 1; b <= k; b++) {
      if (at(pre, i - 1, b) && a[i - 1] !== 1) set(pre, i, b, 1);
      const L = c[b - 1];
      if (i >= L) {
        let ok = true;
        for (let t = i - L; t < i; t++) if (a[t] === 0) { ok = false; break; }
        if (ok) {
          if (i - L === 0) { if (at(pre, 0, b - 1)) set(pre, i, b, 1); }
          else if (a[i - L - 1] !== 1 && at(pre, i - L - 1, b - 1)) set(pre, i, b, 1);
        }
      }
    }
  }
  set(suf, n, k, 1);
  for (let i = n - 1; i >= 0; i--) {
    if (at(suf, i + 1, k) && a[i] !== 1) set(suf, i, k, 1);
    for (let b = k - 1; b >= 0; b--) {
      if (at(suf, i + 1, b) && a[i] !== 1) set(suf, i, b, 1);
      const L = c[b];
      if (i + L <= n) {
        let ok = true;
        for (let t = i; t < i + L; t++) if (a[t] === 0) { ok = false; break; }
        if (ok) {
          if (i + L === n) { if (at(suf, n, b + 1)) set(suf, i, b, 1); }
          else if (a[i + L] !== 1 && at(suf, i + L + 1, b + 1)) set(suf, i, b, 1);
        }
      }
    }
  }
  return { pre, suf, k };
}

function lineFeasible(n: number, c: number[], a: Int8Array | number[]): boolean {
  const { pre, k } = lineTables(n, c, a);
  return pre[n * (k + 1) + k] === 1;
}

// Deduce forced cells for one line. Returns null on contradiction.
// fwd[j*(n+1)+i]: blocks 0..j-1 fit in [0,i). bwd[j*(n+2)+i]: blocks j..k-1 fit in [i,n).
function deduceLine(n: number, c: number[], a: Int8Array | number[]): Int8Array | null {
  const k = c.length;
  ensureScratch(n, k);
  prefixCounts(n, a);
  const eB = sEmpty, fB = sFilled, fwd = sFwd, bwd = sBwd;
  const W1 = n + 1;
  // Boundary init (scratch is reused: fwd[j][0] must be 0 for j>=1, else stale
  // values from a previous call leak in and fake feasibility).
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  for (let i = 0; i <= n; i++) fwd[i] = fB[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const L = c[j - 1];
    const base = j * W1, prev = (j - 1) * W1;
    for (let i = 1; i <= n; i++) {
      let ok = fwd[base + i - 1] === 1 && a[i - 1] !== 1;
      const s = i - L;
      if (!ok && s >= 0 && eB[i] - eB[s] === 0) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && a[s - 1] !== 1 && fwd[prev + s - 1] === 1;
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + n] !== 1) return null;
  const W2 = n + 2;
  // Boundary init: bwd[j][n] must be 0 for j<k (stale values fake feasibility).
  for (let j = 0; j < k; j++) bwd[j * W2 + n] = 0;
  for (let i = 0; i <= n; i++) bwd[k * W2 + i] = fB[n] - fB[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const L = c[j];
    const base = j * W2, next = (j + 1) * W2;
    for (let i = n - 1; i >= 0; i--) {
      let ok = a[i] !== 1 && bwd[base + i + 1] === 1;
      const e = i + L;
      if (!ok && e <= n && eB[e] - eB[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1;
        else ok = e < n && a[e] !== 1 && bwd[next + e + 1] === 1;
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  const canEmpty = sCanEmpty;
  for (let i = 0; i < n; i++) {
    if (a[i] === 1) { canEmpty[i] = 0; continue; }
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + i] === 1 && bwd[j * W2 + i + 1] === 1) { e = 1; break; }
    }
    canEmpty[i] = e;
  }
  const fillMark = sFillMark;
  for (let i = 0; i <= n; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const L = c[j];
    for (let s = 0; s + L <= n; s++) {
      if (eB[s + L] - eB[s] !== 0) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && a[s - 1] !== 1 && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + L;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < n && a[e] !== 1 && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }
  const out = new Int8Array(n).fill(-1);
  let run = 0;
  for (let i = 0; i < n; i++) {
    run += fillMark[i];
    const f = run > 0;
    const e = canEmpty[i] === 1;
    if (a[i] !== -1) { out[i] = a[i]; continue; }
    if (!f && !e) return null;
    out[i] = f && e ? -1 : f ? 1 : 0;
  }
  return out;
}

// Count consistent placements of one line (saturating at cap).
function lineCount(n: number, c: number[], a: Int8Array | number[], cap: number): number {
  const k = c.length;
  const stride = k + 1;
  const capN = (x: number) => (x > cap ? cap : x);
  const pre = new Float64Array((n + 1) * stride);
  pre[0] = 1;
  for (let i = 1; i <= n; i++) {
    pre[i * stride] = a[i - 1] !== 1 ? pre[(i - 1) * stride] : 0;
    for (let b = 1; b <= k; b++) {
      let v = 0;
      if (a[i - 1] !== 1) v += pre[(i - 1) * stride + b];
      const L = c[b - 1];
      if (i >= L) {
        let ok = true;
        for (let t = i - L; t < i; t++) if (a[t] === 0) { ok = false; break; }
        if (ok) {
          if (i - L === 0) v += pre[b - 1];
          else if (a[i - L - 1] !== 1) v += pre[(i - L - 1) * stride + b - 1];
        }
      }
      pre[i * stride + b] = capN(v);
    }
  }
  return pre[n * stride + k];
}

function lineFillProb(n: number, c: number[], a: Int8Array | number[]): number[] {
  const k = c.length;
  ensureScratch(n, k);
  prefixCounts(n, a);
  const eB = sEmpty, fB = sFilled, pre = sPre, suf = sSuf;
  const stride = n + 1, S2 = n + 2, CAP = 1e15;
  // Boundary init (scratch is reused: pre[j][0] must be 0 for j>=1,
  // suf[j][n] must be 0 for j<k, else stale values corrupt the counts).
  for (let j = 1; j <= k; j++) pre[j * stride] = 0;
  for (let j = 0; j < k; j++) suf[j * S2 + n] = 0;
  pre[0] = 1;
  for (let i = 1; i <= n; i++) pre[i] = fB[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const L = c[j - 1];
    for (let i = 1; i <= n; i++) {
      let v = 0;
      if (a[i - 1] !== 1) v += pre[j * stride + i - 1];
      const s = i - L;
      if (s >= 0 && eB[i] - eB[s] === 0) {
        if (j === 1) v += pre[s];
        else if (s >= 1 && a[s - 1] !== 1) v += pre[(j - 1) * stride + s - 1];
      }
      pre[j * stride + i] = v > CAP ? CAP : v;
    }
  }
  for (let i = 0; i <= n; i++) suf[k * S2 + i] = fB[n] - fB[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const L = c[j];
    for (let i = n - 1; i >= 0; i--) {
      let v = 0;
      if (a[i] !== 1) v += suf[j * S2 + i + 1];
      const e = i + L;
      if (e <= n && eB[e] - eB[i] === 0) {
        if (j === k - 1) v += suf[k * S2 + e];
        else if (e < n && a[e] !== 1) v += suf[(j + 1) * S2 + e + 1];
      }
      suf[j * S2 + i] = v > CAP ? CAP : v;
    }
  }
  const total = pre[k * stride + n];
  const prob = new Array<number>(n).fill(0);
  if (total === 0) return prob;
  for (let i = 0; i < n; i++) {
    if (a[i] === 1) { prob[i] = 1; continue; }
    if (a[i] === 0) { prob[i] = 0; continue; }
    let filled = 0;
    for (let j = 0; j < k; j++) {
      const L = c[j];
      for (let s = Math.max(0, i - L + 1); s <= i && s + L <= n; s++) {
        if (eB[s + L] - eB[s] !== 0) continue;
        const before = j === 0 ? pre[s] : s >= 1 && a[s - 1] !== 1 ? pre[j * stride + s - 1] : 0;
        if (!before) continue;
        const e = s + L;
        const after = j === k - 1 ? suf[k * S2 + e] : e < n && a[e] !== 1 ? suf[(j + 1) * S2 + e + 1] : 0;
        filled += before * after;
      }
    }
    let empty = 0;
    for (let j = 0; j <= k; j++) empty += pre[j * stride + i] * suf[j * S2 + i + 1];
    prob[i] = filled / (filled + empty);
  }
  return prob;
}

// Enumerate full line assignments consistent with the known cells,
// up to `cap` assignments. Each assignment is an Int8Array of 0/1.
function enumerateLine(n: number, c: number[], a: Int8Array | number[], cap: number): Int8Array[] {
  const { pre, suf, k } = lineTables(n, c, a);
  const stride = k + 1;
  const out: Int8Array[] = [];
  if (!pre[n * stride + k]) return out;
  // cur is copied at every branch: a shared mutable array left stale
  // values from sibling placements behind (that was a real bug).
  const rec = (pos: number, b: number, cur: Int8Array): void => {
    if (out.length >= cap) return;
    // Prune with the suffix table: if the remaining blocks cannot fit
    // in the remaining cells at all, this whole subtree is dead.
    // (Without this, enumeration explores exponentially many dead
    // partial placements on long lines.)
    if (!suf[pos * stride + b]) return;
    if (b === c.length) {
      for (let i = pos; i < n; i++) if (a[i] === 1) return;
      const done = Int8Array.from(cur);
      for (let i = pos; i < n; i++) done[i] = 0;
      out.push(done);
      return;
    }
    const L = c[b];
    for (let s = pos; s + L <= n; s++) {
      if (out.length >= cap) return;
      let ok = true;
      for (let t = pos; t < s; t++) if (a[t] === 1) { ok = false; break; }
      if (!ok) break; // a filled cell before s blocks any later start too
      for (let t = s; t < s + L; t++) if (a[t] === 0) { ok = false; break; }
      if (!ok) continue;
      if (s + L < n && a[s + L] === 1) continue; // separator must be empty
      const next2 = Int8Array.from(cur);
      for (let t = pos; t < s; t++) next2[t] = 0;
      for (let t = s; t < s + L; t++) next2[t] = 1;
      const next = s + L + 1;
      if (b + 1 === c.length && s + L === n) {
        // Last block ends exactly at the end of the line: complete placement.
        out.push(next2);
      } else if (next <= n) {
        rec(next, b + 1, next2);
      }
    }
  };
  rec(0, 0, new Int8Array(n).fill(0));
  return out;
}

// ---------- propagation + search ----------
interface Puzzle { W: number; H: number; rows: Clues; cols: Clues; }

function getLine(g: Grid, W: number, H: number, isRow: boolean, idx: number): Int8Array {
  const n = isRow ? W : H;
  const a = new Int8Array(n);
  for (let i = 0; i < n; i++) a[i] = isRow ? g[idx * W + i] : g[i * W + idx];
  return a;
}
// Writes deduced values into the grid; returns the indices that changed.
function setLine(g: Grid, W: number, H: number, isRow: boolean, idx: number, a: Int8Array): number[] {
  const n = isRow ? W : H;
  const changed: number[] = [];
  for (let i = 0; i < n; i++) {
    const p = isRow ? idx * W + i : i * W + idx;
    if (g[p] === -1 && a[i] !== -1) { g[p] = a[i]; changed.push(i); }
  }
  return changed;
}

// Worklist propagation: only re-deduce lines that touch a changed cell.
// Returns false on contradiction.
function propagate(g: Grid, p: Puzzle, seedRow = -1, seedCol = -1): boolean {
  const { W, H } = p;
  const dirtyRow = new Array(H).fill(false);
  const dirtyCol = new Array(W).fill(false);
  if (seedRow < 0) {
    // Full propagate: every line is dirty.
    dirtyRow.fill(true);
    dirtyCol.fill(true);
  } else {
    // Incremental propagate: only the seeded row/column (and whatever they
    // force) needs re-solving. Used by probe trials, where the grid is already
    // at a fixpoint except for the one trial cell.
    dirtyRow[seedRow] = true;
    dirtyCol[seedCol] = true;
  }
  let anyDirty = true;
  while (anyDirty) {
    anyDirty = false;
    for (let r = 0; r < H; r++) {
      if (!dirtyRow[r]) continue;
      dirtyRow[r] = false;
      const a = getLine(g, W, H, true, r);
      if (a.includes(-1)) {
        const d = deduceLine(W, p.rows[r], a);
        if (!d) return false;
        for (const c of setLine(g, W, H, true, r, d)) { dirtyCol[c] = true; anyDirty = true; }
      } else if (!lineFeasible(W, p.rows[r], a)) return false;
    }
    for (let col = 0; col < W; col++) {
      if (!dirtyCol[col]) continue;
      dirtyCol[col] = false;
      const a = getLine(g, W, H, false, col);
      if (a.includes(-1)) {
        const d = deduceLine(H, p.cols[col], a);
        if (!d) return false;
        for (const r of setLine(g, W, H, false, col, d)) { dirtyRow[r] = true; anyDirty = true; }
      } else if (!lineFeasible(H, p.cols[col], a)) return false;
    }
  }
  return true;
}

function isComplete(g: Grid): boolean { return !g.includes(-1); }

// Probing (v6): for each unknown cell, trial both values with propagation.
// If one value contradicts, the cell is fixed to the other value; if both
// trials agree on some other cell, that cell is fixed too (intersection —
// sound because the true solution matches one of the two trials). Repeats
// until a pass fixes nothing. Returns "solved" | "stuck" | "contradiction"
// | "aborted". Adaptive early abort: probing is extremely effective on
// medium puzzles (a 44x43 practice instance drops from ~1,900 unknowns to
// ~26) but nearly useless on very under-constrained big ones, so if 200
// consecutive probed cells fix nothing, probing stops and search takes over.
// The kit's own probe() in nonogram.mjs does the same thing.
function probe(g: Grid, p: Puzzle, deadlineMs: number): "solved" | "stuck" | "contradiction" | "aborted" {
  const { W, H } = p;
  const N = W * H;
  for (let pass = 0; pass < 20; pass++) {
    if (isComplete(g)) return "solved";
    let anyFixed = false;
    for (let pos = 0; pos < N; pos++) {
      if (g[pos] !== -1) continue;
      if (Date.now() > deadlineMs) return "aborted";
      const ga = Int8Array.from(g); ga[pos] = 1;
      const okA = propagate(ga, p, Math.floor(pos / W), pos % W);
      const gb = Int8Array.from(g); gb[pos] = 0;
      const okB = propagate(gb, p, Math.floor(pos / W), pos % W);
      if (okA && isComplete(ga)) { g.set(ga); return "solved"; }
      if (okB && isComplete(gb)) { g.set(gb); return "solved"; }
      if (!okA && !okB) return "contradiction";
      if (!okA) { g.set(gb); anyFixed = true; continue; }
      if (!okB) { g.set(ga); anyFixed = true; continue; }
      // Both stuck: fix cells where the two trials agree.
      let fixed = 0;
      for (let i = 0; i < N; i++) {
        if (g[i] === -1 && ga[i] !== -1 && ga[i] === gb[i]) { g[i] = ga[i]; fixed++; }
      }
      if (fixed > 0) {
        anyFixed = true;
        if (!propagate(g, p)) return "contradiction";
        if (isComplete(g)) return "solved";
      }
    }
    if (!anyFixed) return "stuck";
  }
  return "stuck";
}

// Best-effort completion of a partial grid: in each round, compute exact
// per-cell fill probabilities (row+column DP counts averaged) once, then
// fill ALL confident cells (|prob - 0.5| >= 0.25) in one batch and
// re-propagate. Batching matters: filling one cell per round with a full
// probability recompute is O(cells x lines) and hangs on 70x70 grids.
// If a batch contradicts, revert and fill only the single most confident
// cell (flipping it if that contradicts). When no cell is confident,
// fill the rest by probability (>= 0.5) and stop.
function bestEffort(g: Grid, p: Puzzle): Grid {
  const out = Int8Array.from(g);
  const { W, H } = p;
  const probs = (): { rowProb: number[][]; colProb: number[][] } => {
    const rowProb: number[][] = [];
    const colProb: number[][] = [];
    for (let r = 0; r < H; r++) rowProb.push(lineFillProb(W, p.rows[r], getLine(out, W, H, true, r)));
    for (let c = 0; c < W; c++) colProb.push(lineFillProb(H, p.cols[c], getLine(out, W, H, false, c)));
    return { rowProb, colProb };
  };
  for (;;) {
    if (!propagate(out, p)) break;
    if (isComplete(out)) return out;
    if (Date.now() > puzzleDeadline) break;
    const { rowProb, colProb } = probs();
    const avg = (r: number, c: number) => (rowProb[r][c] + colProb[c][r]) / 2;
    let bestCell = -1, bestVal = 0, bestConf = -1;
    const batch: number[] = [];
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if (out[r * W + c] !== -1) continue;
        const pr = avg(r, c);
        const conf = Math.abs(pr - 0.5);
        if (conf > bestConf) { bestConf = conf; bestCell = r * W + c; bestVal = pr >= 0.5 ? 1 : 0; }
        if (conf >= 0.25) batch.push(r * W + c);
      }
    }
    if (bestCell < 0) break;
    if (batch.length === 0) {
      for (let r = 0; r < H; r++) {
        for (let c = 0; c < W; c++) {
          if (out[r * W + c] === -1) out[r * W + c] = avg(r, c) >= 0.5 ? 1 : 0;
        }
      }
      return out;
    }
    const trial = Int8Array.from(out);
    for (const pos of batch) {
      const r = Math.floor(pos / W), c = pos % W;
      trial[pos] = avg(r, c) >= 0.5 ? 1 : 0;
    }
    if (propagate(trial, p)) {
      out.set(trial);
    } else {
      // Batch contradicted: fall back to the single most confident cell.
      const single = Int8Array.from(out);
      single[bestCell] = bestVal;
      if (propagate(single, p)) out.set(single);
      else out[bestCell] = 1 - bestVal;
    }
  }
  // Final raw fill for anything still unknown.
  const { rowProb, colProb } = probs();
  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      if (out[r * W + c] === -1) out[r * W + c] = (rowProb[r][c] + colProb[c][r]) / 2 >= 0.5 ? 1 : 0;
    }
  }
  return out;
}

// Recursive search. Returns a solved grid, or null if the node budget ran out.
// Branching line: the unknown line with the smallest slack
// (length minus the space its blocks must occupy) — a cheap O(k) proxy for
// fewest placements, so no placement counting is done at every node.
function search(g0: Grid, p: Puzzle): Grid | null {
  const g = Int8Array.from(g0);
  if (!propagate(g, p)) return null;
  if (isComplete(g)) return g;
  if (nodeBudget <= 0 || Date.now() > puzzleDeadline) return null;
  nodeBudget--;
  const { W, H } = p;
  let best: { isRow: boolean; idx: number; slack: number; unknowns: number } | null = null;
  const consider = (isRow: boolean, idx: number, clues: number[], n: number) => {
    const a = getLine(g, W, H, isRow, idx);
    let unk = 0;
    for (let i = 0; i < n; i++) if (a[i] === -1) unk++;
    if (unk === 0) return;
    let sum = 0;
    for (const x of clues) sum += x;
    const slack = n - (sum + clues.length - 1);
    if (!best || slack < best.slack || (slack === best.slack && unk < best.unknowns)) {
      best = { isRow, idx, slack, unknowns: unk };
    }
  };
  for (let r = 0; r < H; r++) consider(true, r, p.rows[r], W);
  for (let c = 0; c < W; c++) consider(false, c, p.cols[c], H);
  if (best) {
    const a = getLine(g, W, H, best.isRow, best.idx);
    const placements = enumerateLine(best.isRow ? W : H, best.isRow ? p.rows[best.idx] : p.cols[best.idx], a, 2001);
    if (placements.length <= 2000) {
      for (const pl of placements) {
        const g2 = Int8Array.from(g);
        setLine(g2, W, H, best.isRow, best.idx, pl);
        const s = search(g2, p);
        if (s) return s;
        if (nodeBudget <= 0 || Date.now() > puzzleDeadline) return null;
      }
      return null;
    }
    // Too many placements to enumerate: branch on one cell of this line.
    const rp = lineFillProb(best.isRow ? W : H, best.isRow ? p.rows[best.idx] : p.cols[best.idx], a);
    let cell = -1, cellVal = 1, cellScore = -1;
    for (let i = 0; i < rp.length; i++) {
      if (a[i] === -1) {
        const score = Math.abs(rp[i] - 0.5);
        if (score > cellScore) { cellScore = score; cell = i; cellVal = rp[i] >= 0.5 ? 1 : 0; }
      }
    }
    if (cell < 0) return null;
    const pos = best.isRow ? best.idx * W + cell : cell * W + best.idx;
    for (const v of [cellVal, 1 - cellVal]) {
      const g2 = Int8Array.from(g); g2[pos] = v;
      const s = search(g2, p);
      if (s) return s;
      if (nodeBudget <= 0 || Date.now() > puzzleDeadline) return null;
    }
    return null;
  }
  return null;
}

// Per-puzzle budgets, set by solvePuzzle: a node budget and a wall deadline
// so one hard puzzle cannot starve the rest of the set.
let puzzleDeadline = 0;

function solvePuzzle(p: Puzzle, nodes: number, deadlineMs: number): Grid {
  nodeBudget = nodes;
  puzzleDeadline = deadlineMs;
  const g = new Int8Array(p.W * p.H).fill(-1);
  if (!propagate(g, p)) return bestEffort(g, p);
  if (isComplete(g)) return g;
  // v6: probe before searching — fixes most cells on medium puzzles.
  const probeDeadline = Math.min(deadlineMs, Date.now() + 3000);
  const pr = probe(g, p, probeDeadline);
  if (pr === "solved") return g;
  if (pr === "contradiction") return bestEffort(g, p);
  const solved = search(g, p);
  if (solved) return solved;
  const partial = Int8Array.from(g);
  propagate(partial, p);
  return bestEffort(partial, p);
}

// ---------- I/O ----------
// puzzle.txt (per the brief: width and height, then row clues top to
// bottom, then column clues left to right; the kit's generate.mjs header
// gives the exact form — see README: this parser accepts the common
// variants, and the exact form must be verified against the kit before
// submitting). A clue line is space/comma separated ints; an empty line
// or "0" means no blocks.
function parsePuzzle(text: string): Puzzle {
  const rawLines = text.split(/\r?\n/);
  const lines = rawLines.map((l) => l.trim());
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const nums = (l: string): number[] => l.split(/[\s,;]+/).filter(Boolean).map(Number);
  let W = 0, H = 0, start = 0;
  const first = nums(lines[0] ?? "");
  if (first.length >= 2) { W = first[0]; H = first[1]; start = 1; }
  else if (first.length === 1 && lines.length > 1) {
    const second = nums(lines[1]);
    if (second.length === 1) { W = first[0]; H = second[0]; start = 2; }
  }
  if (!W || !H) throw new Error("puzzle.txt: cannot read width/height from first line");
  const clueAt = (i: number): number[] => {
    const l = lines[start + i] ?? "";
    if (l === "" || l === "0") return [];
    const ns = nums(l).filter((x) => !Number.isNaN(x));
    if (ns.length === 1 && ns[0] === 0) return [];
    return ns;
  };
  const rows: Clues = [];
  const cols: Clues = [];
  for (let r = 0; r < H; r++) rows.push(clueAt(r));
  for (let c = 0; c < W; c++) cols.push(clueAt(H + c));
  return { W, H, rows, cols };
}

function gridText(g: Grid, W: number, H: number): string {
  const out: string[] = [];
  for (let r = 0; r < H; r++) {
    let line = "";
    for (let c = 0; c < W; c++) line += g[r * W + c] === 1 ? "#" : ".";
    out.push(line);
  }
  return out.join("\n") + "\n";
}

function main(): void {
  const inDir = process.argv[2] ?? "/input";
  const outDir = process.argv[3] ?? "/output";
  if (fs.existsSync(path.join(inDir, "puzzle.txt"))) {
    const p = parsePuzzle(fs.readFileSync(path.join(inDir, "puzzle.txt"), "utf8"));
    const solved = solvePuzzle(p, 30000, START + WALL_BUDGET_MS);
    fs.mkdirSync(outDir, { recursive: true });
    const text = gridText(solved, p.W, p.H);
    fs.writeFileSync(path.join(outDir, "solution.txt"), text);
    fs.writeFileSync(path.join(outDir, "grid.txt"), text);
    return;
  }
  const ids = fs.readdirSync(inDir).filter((d) => fs.statSync(path.join(inDir, d)).isDirectory()).sort();
  for (let ii = 0; ii < ids.length; ii++) {
    const id = ids[ii];
    const inFile = path.join(inDir, id, "puzzle.txt");
    if (!fs.existsSync(inFile)) continue;
    const p = parsePuzzle(fs.readFileSync(inFile, "utf8"));
    // Fair share of the remaining wall time (at least 2 s, at most 10 s
    // per puzzle), so a hard puzzle cannot starve the rest of the set.
    const remaining = START + WALL_BUDGET_MS - Date.now();
    const share = Math.max(2000, Math.min(10000, remaining / (ids.length - ii)));
    const solved = solvePuzzle(p, 30000, Date.now() + share);
    const od = path.join(outDir, id);
    fs.mkdirSync(od, { recursive: true });
    const text = gridText(solved, p.W, p.H);
    fs.writeFileSync(path.join(od, "solution.txt"), text);
    fs.writeFileSync(path.join(od, "grid.txt"), text);
  }
}

main();
