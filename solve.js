// Fast drop-in for makefun-diff 1.0.0.
//
// Same exact algorithm as the reference (common prefix, then common suffix,
// then Myers's greedy forward search with the deletion-on-tie rule and no edge
// pruning), but engineered for speed:
//   - lines are interned to integer ids once, so every comparison in the hot
//     search is an int comparison, not a string comparison;
//   - the search keeps one Int32Array of x positions per depth d (the V
//     array), instead of one heap object per (d, k) cell with a linked list
//     of components; the edit script is recovered by backtracking, re-deriving
//     each move from the recorded V rows with the same rule the forward
//     search used, so the script is identical to the reference's.
//   - the patch is formatted exactly as the reference formats it.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one); each line is interned to an id in the shared table as it is built. Returns { lines, ids }. */
function tokenize(text, table) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array(last + 1);
  const ids = new Int32Array(last + 1);
  let n = 0;
  for (let i = 0; i < last; i++) {
    const s = parts[i] + '\n';
    lines[n] = s;
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    ids[n] = id;
    n++;
  }
  if (parts[last] !== '') {
    const s = parts[last];
    lines[n] = s;
    let id = table.get(s);
    if (id === undefined) {
      id = table.size;
      table.set(s, id);
    }
    ids[n] = id;
    n++;
  }
  lines.length = n;
  return { lines, ids: ids.subarray(0, n) };
}

/**
 * The runs of the edit script of the trimmed middles, [{ kind, count }],
 * in order. A and B are the interned id arrays; the middle of A is
 * [a0, a1), of B [b0, b1). Reproduces the reference's forward greedy
 * search exactly (same cells visited in the same order, same tie-break,
 * same stop cell), then backtracks to the script.
 */
function editRuns(A, a0, a1, B, b0, b1) {
  const N = a1 - a0;
  const M = b1 - b0;
  if (N === 0 && M === 0) return [];
  // Vs[d] is an Int32Array of length 2d+1: Vs[d][k + d] is the x reached on
  // diagonal k at depth d, after the snake, stored as x + 1 (0 = no path).
  const Vs = [];
  // Depth 0: the initial snake from (0, 0).
  {
    let x = 0;
    let y = 0;
    while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
      x++;
      y++;
    }
    const v0 = new Int32Array(1);
    v0[0] = x + 1;
    Vs.push(v0);
    if (x >= N && y >= M) return [{ kind: KEEP, count: x }];
  }
  const maxEdit = N + M;
  let foundD = -1;
  let foundK = 0;
  for (let d = 1; d <= maxEdit; d++) {
    const prev = Vs[d - 1];
    const cur = new Int32Array(2 * d + 1);
    for (let k = -d; k <= d; k += 2) {
      // Predecessor on k-1 (deletion) and on k+1 (insertion), at depth d-1.
      // Stored values are x + 1 (0 = no path); out-of-range reads are undefined.
      const vpDel = prev[k - 1 + (d - 1)];
      const vpIns = prev[k + 1 + (d - 1)];
      let delMid = -1;
      let insMid = -1;
      if (vpDel !== undefined && vpDel !== 0 && vpDel - 1 < N) delMid = vpDel;
      if (vpIns !== undefined && vpIns !== 0 && vpIns - 1 - (k + 1) < M) insMid = vpIns - 1;
      if (delMid === -1 && insMid === -1) continue;
      // The reference's tie-break: the move further into the old text,
      // and the deletion when both reach one point.
      let x;
      if (delMid !== -1 && (insMid === -1 || delMid >= insMid)) {
        x = delMid;
      } else {
        x = insMid;
      }
      let y = x - k;
      while (x < N && y < M && A[a0 + x] === B[b0 + y]) {
        x++;
        y++;
      }
      cur[k + d] = x + 1;
      if (x >= N && y >= M) {
        foundD = d;
        foundK = k;
        break;
      }
    }
    Vs.push(cur);
    if (foundD !== -1) break;
  }
  if (foundD === -1) throw new Error('makefun-diff: the search ended without reaching both ends');
  // Backtrack from (foundD, foundK) at (N, M) to the script, in reverse.
  const rev = []; // { kind, count } segments, last first
  let d = foundD;
  let k = foundK;
  let x = N;
  let y = M;
  while (d > 0) {
    const prev = Vs[d - 1];
    // Stored values are x + 1 (0 = no path); out-of-range reads are undefined.
    const vpDel = prev[k - 1 + (d - 1)];
    const vpIns = prev[k + 1 + (d - 1)];
    let delMid = -1;
    let insMid = -1;
    if (vpDel !== undefined && vpDel !== 0 && vpDel - 1 < N) delMid = vpDel;
    if (vpIns !== undefined && vpIns !== 0 && vpIns - 1 - (k + 1) < M) insMid = vpIns - 1;
    const isDel = delMid !== -1 && (insMid === -1 || delMid >= insMid);
    const xMid = isDel ? delMid : insMid;
    const yMid = xMid - k;
    // The snake from (xMid, yMid) to (x, y): kept lines.
    if (x > xMid) rev.push({ kind: KEEP, count: x - xMid });
    if (isDel) {
      rev.push({ kind: DELETE, count: 1 });
      x = xMid - 1;
      y = yMid;
      k = k - 1;
    } else {
      rev.push({ kind: INSERT, count: 1 });
      x = xMid;
      y = yMid - 1;
      k = k + 1;
    }
    d--;
  }
  // Depth 0: the initial snake from (0, 0) to (x, y), all kept.
  if (x > 0) rev.push({ kind: KEEP, count: x });
  // Reverse and merge adjacent runs of one kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header rule). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const table = new Map();
  const ta = tokenize(input.old, table);
  const tb = tokenize(input.new, table);
  const a = ta.lines;
  const b = tb.lines;
  const idA = ta.ids;
  const idB = tb.ids;
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && idA[prefix] === idB[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && idA[n - 1 - suffix] === idB[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(idA, prefix, n - suffix, idB, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** The answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
