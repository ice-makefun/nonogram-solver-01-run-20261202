// Nonogram solver: exact line solving by forward/backward dynamic
// programming, then probing, then depth-first search.
//
// One run answers every instance under MAKEFUN_INPUT_DIR (default /input):
// each instance holds puzzle.txt and the solver writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output).
//
// The run is fully deterministic: the search is budgeted in line solves,
// never in wall time, and nothing reads the clock, randomness, or the
// environment beyond the two directory variables.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OPEN = 0; // cell not yet decided
const DARK = 1; // cell filled
const BLANK = 2; // cell empty

// ---------------------------------------------------------------------------
// Exact line solver
//
// solveLineCells(line, clue, out) writes into `out` every cell that all
// placements of the clue's blocks agree on, and answers true; it answers
// false when no placement of the blocks fits the known cells.
//
// Two tables drive it, both built with prefix sums so the "no filled /
// no empty in a span" tests are O(1):
//   fwd[j][i]  - blocks 0..j-1 fit in cells [0, i)
//   bwd[j][i]  - blocks j..k-1 fit in cells [i, L)
// A cell may be empty when some split j has fwd[j][c] and bwd[j][c+1]; a
// block placement is feasible when its span holds no empty cell and both
// neighbours check out. A cell covered by a feasible placement and unable
// to be empty is forced filled; one able to be empty and covered by no
// placement is forced empty; both possible stays open; neither possible
// is a contradiction.
//
// The tables live in scratch buffers reused across calls. The region a
// call uses is zeroed before use: a stale entry from a longer earlier
// line would otherwise corrupt the result.

const scratch = {
  fwd: new Uint8Array(0),
  bwd: new Uint8Array(0),
  emptyPref: new Int32Array(0),
  filledPref: new Int32Array(0),
  cover: new Int32Array(0),
  mayBeBlank: new Uint8Array(0),
};

function growScratch(len, blocks) {
  if (scratch.fwd.length < (blocks + 1) * (len + 1)) scratch.fwd = new Uint8Array((blocks + 1) * (len + 1));
  if (scratch.bwd.length < (blocks + 1) * (len + 2)) scratch.bwd = new Uint8Array((blocks + 1) * (len + 2));
  if (scratch.emptyPref.length < len + 1) scratch.emptyPref = new Int32Array(len + 1);
  if (scratch.filledPref.length < len + 1) scratch.filledPref = new Int32Array(len + 1);
  if (scratch.cover.length < len + 1) scratch.cover = new Int32Array(len + 1);
  if (scratch.mayBeBlank.length < len) scratch.mayBeBlank = new Uint8Array(len);
}

export function solveLineCells(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  growScratch(L, k);
  const { fwd, bwd, emptyPref, filledPref, cover, mayBeBlank } = scratch;
  const strideF = L + 1;
  const strideB = L + 2;

  emptyPref[0] = 0;
  filledPref[0] = 0;
  for (let i = 0; i < L; i++) {
    emptyPref[i + 1] = emptyPref[i] + (line[i] === BLANK ? 1 : 0);
    filledPref[i + 1] = filledPref[i] + (line[i] === DARK ? 1 : 0);
  }
  const hasBlank = (a, b) => emptyPref[b] - emptyPref[a] > 0;
  const hasDark = (a, b) => filledPref[b] - filledPref[a] > 0;

  // Zero the region this call uses; never trust a previous line's tables.
  fwd.fill(0, 0, (k + 1) * strideF);
  bwd.fill(0, 0, (k + 1) * strideB);
  mayBeBlank.fill(0, 0, L);
  cover.fill(0, 0, L + 1);

  // Forward table: fwd[j][i] is fwd[j * strideF + i].
  for (let i = 0; i <= L; i++) fwd[i] = hasDark(0, i) ? 0 : 1;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * strideF;
    const prev = (j - 1) * strideF;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[row + i - 1] === 1 && line[i - 1] !== DARK;
      const s = i - len;
      if (!ok && s >= 0 && !hasBlank(s, i)) {
        if (j === 1) ok = fwd[s] === 1;
        else ok = s >= 1 && line[s - 1] !== DARK && fwd[prev + s - 1] === 1;
      }
      fwd[row + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * strideF + L] !== 1) return false;

  // Backward table: bwd[j][i] is bwd[j * strideB + i].
  for (let i = 0; i <= L; i++) bwd[k * strideB + i] = hasDark(i, L) ? 0 : 1;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * strideB;
    const next = (j + 1) * strideB;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== DARK && bwd[row + i + 1] === 1;
      const e = i + len;
      if (!ok && e <= L && !hasBlank(i, e)) {
        if (j === k - 1) ok = bwd[k * strideB + e] === 1;
        else ok = e < L && line[e] !== DARK && bwd[next + e + 1] === 1;
      }
      bwd[row + i] = ok ? 1 : 0;
    }
  }

  // Cells that some placement leaves empty. A known filled cell is never
  // marked: it cannot be empty by definition.
  for (let c = 0; c < L; c++) {
    if (line[c] === DARK) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * strideF + c] === 1 && bwd[j * strideB + c + 1] === 1) {
        mayBeBlank[c] = 1;
        break;
      }
    }
  }

  // Feasible placements, recorded as a difference array over the line.
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (hasBlank(s, s + len)) continue;
      const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== DARK && fwd[j * strideF + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1 ? bwd[k * strideB + e] === 1 : e < L && line[e] !== DARK && bwd[(j + 1) * strideB + e + 1] === 1;
      if (!right) continue;
      cover[s]++;
      cover[e]--;
    }
  }

  let depth = 0;
  for (let c = 0; c < L; c++) {
    depth += cover[c];
    const covered = depth > 0;
    const blank = mayBeBlank[c] === 1;
    if (!covered && !blank) return false;
    out[c] = covered && blank ? OPEN : covered ? DARK : BLANK;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle plumbing

function clueOfLine(cells) {
  const out = [];
  let run = 0;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === DARK) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// A grid with no open cell satisfies every clue.
export function verifyGrid(puz, grid) {
  const W = puz.width;
  const H = puz.height;
  for (let y = 0; y < H; y++) {
    if (!sameClue(clueOfLine(grid.subarray(y * W, (y + 1) * W)), puz.rows[y])) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!sameClue(clueOfLine(col), puz.cols[x])) return false;
  }
  return true;
}

// Per-puzzle working state: the work tally (line solves spent) and the
// line buffers reused by every settle call.
function makeCtx(puz) {
  return {
    puz,
    work: 0,
    rowIn: new Int8Array(puz.width),
    rowOut: new Int8Array(puz.width),
    colIn: new Int8Array(puz.height),
    colOut: new Int8Array(puz.height),
  };
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point
//
// Only dirty lines are re-solved; setting a cell dirties the crossing
// line; a line with no open cell is skipped. Every line solve counts 1
// against ctx.work, and work past `workLimit` stops with 'stuck' and
// outOfWork set. Answers 'solved' | 'stuck' | 'contradiction'.

function settleGrid(ctx, grid, rowDirty, colDirty, workLimit) {
  const { puz } = ctx;
  const W = puz.width;
  const H = puz.height;
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let open = 0;
      for (let x = 0; x < W; x++) {
        ctx.rowIn[x] = grid[y * W + x];
        if (ctx.rowIn[x] === OPEN) open++;
      }
      if (open === 0) continue;
      if (++ctx.work > workLimit) return { status: 'stuck', outOfWork: true };
      if (!solveLineCells(ctx.rowIn, puz.rows[y], ctx.rowOut)) return { status: 'contradiction', outOfWork: false };
      for (let x = 0; x < W; x++) {
        if (ctx.rowOut[x] !== ctx.rowIn[x]) {
          grid[y * W + x] = ctx.rowOut[x];
          colDirty[x] = 1;
          changed = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let open = 0;
      for (let y = 0; y < H; y++) {
        ctx.colIn[y] = grid[y * W + x];
        if (ctx.colIn[y] === OPEN) open++;
      }
      if (open === 0) continue;
      if (++ctx.work > workLimit) return { status: 'stuck', outOfWork: true };
      if (!solveLineCells(ctx.colIn, puz.cols[x], ctx.colOut)) return { status: 'contradiction', outOfWork: false };
      for (let y = 0; y < H; y++) {
        if (ctx.colOut[y] !== ctx.colIn[y]) {
          grid[y * W + x] = ctx.colOut[y];
          rowDirty[y] = 1;
          changed = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === OPEN) return { status: 'stuck', outOfWork: false };
  }
  return { status: verifyGrid(puz, grid) ? 'solved' : 'contradiction', outOfWork: false };
}

// ---------------------------------------------------------------------------
// Probing
//
// After propagation, every open cell is tried filled and then empty, each
// trial propagated with only that cell's row and column dirty. A trial
// that solves the puzzle is adopted at once; a trial that contradicts
// rules its value out and the other trial's grid is adopted; otherwise
// the cells both trials agree on are set and propagation runs again. A
// full pass that moves nothing ends probing.

function probeGrid(ctx, grid, workLimit) {
  const { puz } = ctx;
  const W = puz.width;
  const H = puz.height;
  const allRows = new Uint8Array(H).fill(1);
  const allCols = new Uint8Array(W).fill(1);
  const first = settleGrid(ctx, grid, allRows, allCols, workLimit);
  if (first.status !== 'stuck' || first.outOfWork) return first.status;

  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== OPEN) continue;
      const y = (cell / W) | 0;
      const x = cell % W;

      const trialA = grid.slice();
      trialA[cell] = DARK;
      const drA = new Uint8Array(H);
      const dcA = new Uint8Array(W);
      drA[y] = 1;
      dcA[x] = 1;
      const a = settleGrid(ctx, trialA, drA, dcA, workLimit);
      if (a.outOfWork) return 'stuck';
      if (a.status === 'solved') {
        grid.set(trialA);
        return 'solved';
      }

      const trialB = grid.slice();
      trialB[cell] = BLANK;
      const drB = new Uint8Array(H);
      const dcB = new Uint8Array(W);
      drB[y] = 1;
      dcB[x] = 1;
      const b = settleGrid(ctx, trialB, drB, dcB, workLimit);
      if (b.outOfWork) return 'stuck';
      if (b.status === 'solved') {
        grid.set(trialB);
        return 'solved';
      }

      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'contradiction') {
        grid.set(trialB);
        moved = true;
        continue;
      }
      if (b.status === 'contradiction') {
        grid.set(trialA);
        moved = true;
        continue;
      }

      let agreed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === OPEN && trialA[i] !== OPEN && trialA[i] === trialB[i]) {
          grid[i] = trialA[i];
          agreed = true;
        }
      }
      if (agreed) {
        moved = true;
        const r = settleGrid(ctx, grid, new Uint8Array(H).fill(1), new Uint8Array(W).fill(1), workLimit);
        if (r.outOfWork) return 'stuck';
        if (r.status !== 'stuck') return r.status;
      }
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Depth-first search (iterative stack)
//
// Each node propagates with only its branch cell's row and column dirty
// (the root: every line dirty). A stuck node branches on the first open
// cell of the row or column with the fewest open cells; the empty child
// is pushed first so the filled child is tried first. Work past the
// puzzle budget ends the search with null, and the caller then writes
// the partial grid with open cells as '.'.

function pickBranch(puz, grid) {
  const W = puz.width;
  const H = puz.height;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === OPEN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === OPEN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

function searchGrid(ctx, startGrid, workLimit) {
  const { puz } = ctx;
  const W = puz.width;
  const H = puz.height;
  const stack = [{ grid: startGrid, branch: -1 }];
  while (stack.length > 0) {
    const node = stack.pop();
    const grid = node.grid;
    let rowDirty;
    let colDirty;
    if (node.branch < 0) {
      rowDirty = new Uint8Array(H).fill(1);
      colDirty = new Uint8Array(W).fill(1);
    } else {
      rowDirty = new Uint8Array(H);
      colDirty = new Uint8Array(W);
      rowDirty[(node.branch / W) | 0] = 1;
      colDirty[node.branch % W] = 1;
    }
    const r = settleGrid(ctx, grid, rowDirty, colDirty, workLimit);
    if (r.outOfWork) return null;
    if (r.status === 'contradiction') continue;
    if (r.status === 'solved') return grid;
    const cell = pickBranch(puz, grid);
    if (cell < 0) continue;
    const childBlank = grid.slice();
    childBlank[cell] = BLANK;
    const childDark = grid.slice();
    childDark[cell] = DARK;
    stack.push({ grid: childBlank, branch: cell });
    stack.push({ grid: childDark, branch: cell });
  }
  return null;
}

// ---------------------------------------------------------------------------
// One puzzle: probe first (it cracks the mid-size ones), then search with
// whatever budget is left. Budgets are counted in line solves; the probe
// cap is a sub-budget inside the same total.

export function solvePuzzle(puz) {
  const cells = puz.width * puz.height;
  let budget;
  let probeCap;
  if (cells <= 1200) {
    budget = 60000;
    probeCap = 80000;
  } else if (cells <= 2500) {
    budget = 120000;
    probeCap = 80000;
  } else {
    budget = 60000;
    probeCap = 30000;
  }
  const ctx = makeCtx(puz);
  const grid = new Int8Array(cells);
  const probeLimit = ctx.work + Math.min(probeCap, budget);
  const probed = probeGrid(ctx, grid, probeLimit);
  if (probed === 'solved' || probed === 'contradiction') return grid;
  const found = searchGrid(ctx, grid, budget);
  return found === null ? grid : found;
}

// ---------------------------------------------------------------------------
// Entry point

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

function main() {
  const inDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inDir).sort()) {
    const puz = parsePuzzle(readFileSync(join(inDir, id, 'puzzle.txt'), 'utf8'));
    const grid = solvePuzzle(puz);
    const rows = [];
    for (let y = 0; y < puz.height; y++) {
      let line = '';
      for (let x = 0; x < puz.width; x++) line += grid[y * puz.width + x] === DARK ? '#' : '.';
      rows.push(line);
    }
    mkdirSync(join(outDir, id), { recursive: true });
    writeFileSync(join(outDir, id, 'solution.txt'), rows.join('\n') + '\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
