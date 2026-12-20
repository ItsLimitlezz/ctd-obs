// Which of the freshly read log lines are new. A log has no line numbers, so the last 50 shown lines are used as
// context: the earliest full match in the window marks the end of the shown lines (an earlier partial match covers a
// read window that starts in the middle of what is shown). No match at all means the shown lines are gone for good.
export function newFrom(have, fresh) {
  if (have.length === 0) return { start: 0, reset: false };
  if (fresh.length === 0) return { start: 0, reset: false };
  const ctx = have.slice(-50);
  const n = ctx.length;
  // full match: the whole context appears in the window; take the earliest place it does
  for (let i = n - 1; i < fresh.length; i++) {
    let all = true;
    for (let k = 0; k < n; k++) {
      if (fresh[i - n + 1 + k] !== ctx[k]) { all = false; break; }
    }
    if (all) return { start: i + 1, reset: false };
  }
  // partial match: the window starts inside the shown lines; take the largest overlap
  let best = -1;
  for (let i = 0; i <= Math.min(n - 1, fresh.length) - 1; i++) {
    let all = true;
    for (let k = 0; k <= i; k++) {
      if (fresh[k] !== ctx[n - 1 - i + k]) { all = false; break; }
    }
    if (all) best = i;
  }
  if (best >= 0) return { start: best + 1, reset: false };
  return { start: 0, reset: true };
}
