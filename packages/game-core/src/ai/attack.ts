import { getRuleSet } from '../rules/index.js';
import type { HuEvaluation, OrdinaryHandTile } from '../state.js';
import { evaluateDiscards, naturalWaits } from './discard.js';
import type { AiObservation } from './observation.js';
import { projectOrdinaryDraw } from './peng.js';
import { countFaces, createHandEvaluator } from './shanten.js';

type Candidate = ReturnType<typeof evaluateDiscards>[number];
type TileId = OrdinaryHandTile['id'];
interface Metric {
  rank: number;
  E: number;
  Q: number;
  Qdiscard: number;
  C: number;
  Cdiscard: number;
  M: number;
}

// rank is the frozen evaluator's index, not the search traversal order.
export function selectAttack(rows: readonly Metric[], n: number, window: number, lambda = 0) {
  if (!rows.length || n <= 4) return 0;
  const q = (r: Metric) => (n < 8 ? r.Qdiscard : r.Q);
  const c = (r: Metric) => (n < 8 ? r.Cdiscard : r.C);
  const ref = rows.reduce((a, b) =>
    b.E > a.E || (b.E === a.E && (q(b) > q(a) || (q(b) === q(a) && b.rank < a.rank))) ? b : a,
  );
  const pool = rows.filter((r) => ref.E - r.E <= window);
  if (!ref.E || !pool.some((r) => q(r) > 0)) return 0;
  const k = n < 8 ? 2 : 1;
  const score = (r: Metric) => q(r) - k * (ref.E - r.E) + (n > 8 ? lambda : 0) * k * r.M;
  return pool
    .filter((r) => r.E === ref.E || (c(r) >= c(ref) && q(r) > q(ref)))
    .reduce((a, b) => {
      const diff = score(b) - score(a);
      // Q denominators are <=124; M uses the same U<=124 and λ is 0 or 1/2.
      // Distinct rational scores differ by at least 1/(2*124^3), not 1e-12.
      if (Math.abs(diff) > 1e-12) return diff > 0 ? b : a;
      return b.E > a.E || (b.E === a.E && b.rank < a.rank) ? b : a;
    }, ref).rank;
}

export function improvement(
  standing: AiObservation,
  effective: ReadonlySet<number>,
  reuseProfiles = true,
) {
  const counts = countFaces(standing.hand),
    evaluate = createHandEvaluator(standing.melds, reuseProfiles),
    shanten = evaluate(counts).shanten;
  const unknown = standing.knownCounts.map((k) => 4 - k),
    U = unknown.reduce((a, b) => a + b, 0);
  const branches = unknown.flatMap((mass, index) => {
    if (!mass || effective.has(index)) return [];
    counts[index]!++;
    unknown[index]!--;
    let best = 0,
      unchanged = 0;
    for (let d = 0; d < counts.length; d++) {
      if (!counts[d]) continue;
      counts[d]!--;
      const shape = evaluate(counts);
      counts[d]!++;
      if (shape.shanten !== shanten) continue;
      const E = unknown.reduce((s, u, i) => s + (shape.improving & (1 << i) ? u : 0), 0);
      if (d === index) unchanged = E;
      best = Math.max(best, E);
    }
    unknown[index]!++;
    counts[index]!--;
    return [{ index, unknown: mass, unchanged, gain: best - unchanged }];
  });
  const weight = branches.reduce((s, b) => s + b.gain * b.unknown, 0),
    mass = branches.reduce((s, b) => s + (b.gain ? b.unknown : 0), 0);
  return {
    branches,
    U,
    M: U ? weight / U : 0,
    probability: U ? mass / U : 0,
    conditionalGain: mass ? weight / mass : null,
  };
}

function quality(
  o: AiObservation,
  base: Candidate,
  rank: number,
  details: boolean,
  reuseProfiles: boolean,
) {
  const discarded = o.hand.find((t) => t.id === base.tileId)!;
  const standing = { ...o, hand: o.hand.filter((t) => t.id !== base.tileId) };
  let union = 0,
    self = 0,
    ron = 0,
    converted = 0,
    selfConverted = 0,
    ronConverted = 0,
    selfReceipts = 0,
    ronReceipts = 0;
  const rules = getRuleSet('nanjing-open');
  const branches = base.effectiveFaces.map(({ index, unknown }) => {
    const next = projectOrdinaryDraw(standing, index, discarded);
    const best = evaluateDiscards(next, reuseProfiles)[0]!;
    const mass = (waits: Candidate['legalWaits']) => waits.reduce((s, w) => s + w.unknown, 0);
    const selfLive = mass(best.legalWaits),
      ronLive = mass(best.discardWaits);
    union += unknown * best.legalUnknown;
    self += unknown * selfLive;
    ron += unknown * ronLive;
    if (best.legalUnknown) converted += unknown;
    if (selfLive) selfConverted += unknown;
    if (ronLive) ronConverted += unknown;
    const waits: {
      index: number;
      unknown: number;
      self: HuEvaluation | null;
      discard: HuEvaluation | null;
      selfIncome: number | null;
      payers: { seat: number; amount: number }[];
    }[] = [];
    if (details)
      naturalWaits(
        next,
        next.hand.filter((t) => t.id !== best.tileId),
        best.structuralWaits.reduce((m, i) => m | (1 << i), 0),
        false,
        (i, se, de) => {
          const context = { winnerPlayerIndex: o.playerIndex, playerCount: 4 };
          const remaining = 4 - next.knownCounts[i]!;
          const selfIncome = se
            ? rules
                .getHuScoreTransfers({
                  ...context,
                  source: 'self-draw',
                  drawSource: 'wall-head',
                  evaluation: se,
                })
                .reduce((s, t) => s + t.amount, 0)
            : null;
          const payers = de
            ? [1, 2, 3].map((offset) => {
                const seat = (o.playerIndex + offset) % 4;
                const amount = rules
                  .getHuScoreTransfers({
                    ...context,
                    source: 'discard',
                    payerPlayerIndex: seat,
                    evaluation: de,
                  })
                  .reduce((s, t) => s + t.amount, 0);
                return { seat, amount };
              })
            : [];
          selfReceipts += unknown * remaining * (selfIncome ?? 0);
          ronReceipts += (unknown * remaining * payers.reduce((s, p) => s + p.amount, 0)) / 3;
          waits.push({
            index: i,
            unknown: remaining,
            self: se,
            discard: de || null,
            selfIncome,
            payers,
          });
        },
      );
    return { index, unknown, nextDiscard: best.tileId, waits };
  });
  const E = base.effectiveTileCount;
  const avg = (v: number) => (E ? v / E : 0);
  return {
    tileId: base.tileId,
    standard: base.standard,
    sevenPairs: base.sevenPairs,
    rank,
    E,
    Q: avg(union),
    Qself: avg(self),
    Qdiscard: avg(ron),
    C: avg(converted),
    Cself: avg(selfConverted),
    Cdiscard: avg(ronConverted),
    M: 0,
    effectiveFaces: base.effectiveFaces,
    combinations: union,
    selfIncome: details && self ? selfReceipts / self : null,
    discardIncome: details && ron ? ronReceipts / ron : null,
    branches: details ? branches : undefined,
  };
}

// A single observation owns both caches: projected entities never cross decision boundaries.
export function assessAttack(o: AiObservation, baseline: TileId) {
  const ranked = evaluateDiscards(o),
    one = ranked.filter((c) => c.shanten === 1);
  const n = o.wallCount - (20 - o.visibleFlowers),
    liveFaces = o.knownCounts.filter((k) => k < 4).length;
  const cache = new Map<string, ReturnType<typeof quality>>(),
    gains = new Map<number, ReturnType<typeof improvement>>();
  return (
    window: 0 | 2 | 4,
    {
      maxFaces = 6,
      maxBranches = 96,
      maxImprovement = 128,
      lambda = 0,
      details = false,
      reverse = false,
      reuseProfiles = true,
    } = {},
  ) => {
    const pool = one
      .map((c, rank) => ({ c, rank }))
      .filter(({ c }) => one[0]!.effectiveTileCount - c.effectiveTileCount <= window);
    const eq = pool.reduce((s, { c }) => s + c.effectiveFaces.length, 0),
      m = pool.length * liveFaces - eq;
    const info = { faces: pool.length, eq, m, n };
    const reason =
      ranked.length < 2
        ? 'legal-faces'
        : ranked[0]?.shanten !== 1
          ? 'shanten'
          : n <= 4
            ? 'wall'
            : pool.length < 2
              ? 'window'
              : pool.length > maxFaces
                ? 'face-budget'
                : eq > maxBranches
                  ? 'eq-budget'
                  : lambda && n > 8 && m > maxImprovement
                    ? 'improvement-budget'
                    : null;
    if (reason) return { ...info, chosen: baseline, reason, candidates: undefined };
    if (reverse) pool.reverse();
    const candidates = pool.map(({ c, rank }) => {
      const key = `${rank}/${details}/${reuseProfiles}`;
      let q = cache.get(key);
      if (!q) {
        q = quality(o, c, rank, details, reuseProfiles);
        cache.set(key, q);
      }
      if (!lambda || n <= 8) return q;
      let imp = gains.get(rank);
      if (!imp) {
        imp = improvement(
          { ...o, hand: o.hand.filter((t) => t.id !== c.tileId) },
          new Set(c.effectiveFaces.map((f) => f.index)),
          reuseProfiles,
        );
        gains.set(rank, imp);
      }
      return { ...q, M: imp.M, improvement: imp };
    });
    const selected = selectAttack(candidates, n, window, lambda);
    return {
      ...info,
      reason: null,
      chosen: selected === 0 ? baseline : one[selected]!.tileId,
      candidates,
    };
  };
}
