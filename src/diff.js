// Small line diff for approval cards. No dependencies.
// unifiedDiff(oldText, newText) -> string with "+ ", "- " and "  " prefixed lines and "@@" hunk separators.

const MAX_CELLS = 4_000_000;

function lcsOps(a, b) {
  const n = a.length, m = b.length;
  if (n * m > MAX_CELLS) {   // too big for LCS: treat the whole middle as replaced
    return [...a.map((l) => ['-', l]), ...b.map((l) => ['+', l])];
  }
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push([' ', a[i]]); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) { ops.push(['-', a[i++]]); }
    else { ops.push(['+', b[j++]]); }
  }
  while (i < n) ops.push(['-', a[i++]]);
  while (j < m) ops.push(['+', b[j++]]);
  return ops;
}

function diffOps(oldText, newText) {
  const a = String(oldText).split('\n');
  const b = String(newText).split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  return [
    ...a.slice(0, start).map((l) => [' ', l]),
    ...lcsOps(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((l) => [' ', l]),
  ];
}

function unifiedDiff(oldText, newText, context = 3, maxLines = 400) {
  const ops = diffOps(oldText, newText);
  const changed = ops.map((o, i) => (o[0] !== ' ' ? i : -1)).filter((i) => i >= 0);
  if (!changed.length) return '(no changes)';
  const keep = new Array(ops.length).fill(false);
  for (const i of changed) for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = true;
  const out = [];
  let gap = false;
  for (let i = 0; i < ops.length; i++) {
    if (!keep[i]) { gap = out.length > 0; continue; }
    if (gap) { out.push('@@'); gap = false; }
    out.push(ops[i][0] + ' ' + ops[i][1]);
  }
  if (out.length > maxLines) return out.slice(0, maxLines).join('\n') + `\n… (${out.length - maxLines} more diff lines)`;
  return out.join('\n');
}

module.exports = { unifiedDiff };
