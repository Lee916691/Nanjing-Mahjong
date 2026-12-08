// Sum of reachable target shapes, not a calibrated probability of winning. Unknown copies are
// independently available with weight p. Cap local deficits at two to bound ordinary suit search.
function tails(n: number, p: number) {
  const a = [1, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 4; k > 0; k--) a[k] = a[k]! * (1 - p) + a[k - 1]! * p;
  return a;
}
function groupMass(c: readonly number[], weights: number[][], needed: number) {
  const q = Array<number>(c.length).fill(0),
    melds: number[][] = [],
    totals = new Float64Array(2 * needed + 2),
    seen = new Set<number>();
  for (let i = 0; i < c.length; i++) {
    melds.push([i, i, i]);
    if (c.length === 9 && i < 7) melds.push([i, i + 1, i + 2]);
  }
  function visit(
    start: number,
    m: number,
    pair: number,
    mass: number,
    missing: number,
    key: number,
  ) {
    if (!seen.has(key)) {
      seen.add(key);
      totals[2 * m + pair]! += mass;
    }
    if (m === needed) return;
    for (let j = start; j < melds.length; j++) {
      const meld = melds[j]!;
      let v = mass,
        k = key,
        d = missing;
      for (const i of meld) {
        const n = ++q[i]!;
        k += 5 ** i;
        if (n > 4) v = 0;
        else if (n > c[i]!) {
          const deficit = n - c[i]!;
          d++;
          const w = weights[i]!;
          v = w[deficit - 1] ? (v * w[deficit]!) / w[deficit - 1]! : 0;
        }
      }
      if (v > 0 && d <= 2) visit(j, m + 1, pair, v, d, k);
      for (const i of meld) q[i]!--;
    }
  }
  visit(0, 0, 0, 1, 0, 0);
  for (let i = 0; i < c.length; i++) {
    const d = Math.max(0, 2 - c[i]!);
    if (!weights[i]![d]) continue;
    q[i] = 2;
    visit(0, 0, 1, weights[i]![d]!, d, 2 * 5 ** i);
    q[i] = 0;
  }
  return totals;
}
export function massEvaluator(
  known: readonly number[],
  fixedMelds: number,
  p: number,
  pairWeight = 2.4,
) {
  const weights = known.map((n) => tails(4 - n, p)),
    needed = 4 - fixedMelds;
  const caches = Array.from({ length: 4 }, () => new Map<number, Float64Array>());
  return (counts: readonly number[]) => {
    let total: Float64Array = new Float64Array(2 * needed + 2);
    total[0] = 1;
    for (let suit = 0; suit < 4; suit++) {
      const i = suit * 9,
        c = counts.slice(i, i + 9),
        key = c.reduce((a, n) => a * 5 + n, 0),
        cache = caches[suit]!;
      let g = cache.get(key);
      if (!g) {
        g = groupMass(c, weights.slice(i, i + 9), needed);
        cache.set(key, g);
      }
      const next = new Float64Array(total.length);
      for (let a = 0; a < total.length; a++)
        if (total[a])
          for (let b = 0; a + b < total.length; b++)
            if (!(a & b & 1)) next[a + b]! += total[a]! * g[b]!;
      total = next;
    }
    let score = total[total.length - 1]!;
    if (!fixedMelds) {
      const pairs = new Float64Array(8);
      pairs[0] = 1;
      for (let i = 0; i < counts.length; i++)
        for (let j = 7; j > 0; j--)
          pairs[j]! +=
            pairs[j - 1]! * weights[i]![Math.max(0, 2 - counts[i]!)]! +
            (j >= 2 ? pairs[j - 2]! * weights[i]![Math.max(0, 4 - counts[i]!)]! : 0);
      score += pairWeight * pairs[7]!;
    }
    return score;
  };
}
export function targetMass(
  counts: readonly number[],
  known: readonly number[],
  melds: number,
  p: number,
) {
  return massEvaluator(known, melds, p)(counts);
}
