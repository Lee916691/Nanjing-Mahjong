import { getRuleSet } from '../rules/index.js';
import { defendDiscard, defenseStrategy, defenseTurns, discardRisk } from './defense.js';
import type { DefenseDiagnostic } from './defense.js';
import { evaluateDiscards, naturalWaits } from './discard.js';
import type { AiObservation } from './observation.js';
import { projectOrdinaryDraw } from './peng.js';
import { faceIndex } from './shanten.js';

const name = 'AI_V1_3_1';
const thresholds = {
  goodE: 11,
  goodQ: 4,
  valueE: 8,
  valueQ: 2,
  conversion: 0.5,
  bigShare: 0.5,
  receipt: 168,
};
type Candidate = ReturnType<typeof evaluateDiscards>[number];

export function classifyOneAway(m: ReturnType<typeof oneAwayQuality>) {
  const t = thresholds;
  if (m.E >= t.goodE && m.Q >= t.goodQ) return '好型一向听';
  if (
    m.E >= t.valueE &&
    m.Q >= t.valueQ &&
    m.conversion >= t.conversion &&
    m.bigShare >= t.bigShare &&
    m.receipt >= t.receipt
  )
    return '可信大牌一向听';
  return '普通一向听';
}

export function oneAwayQuality(o: AiObservation, base: Candidate) {
  const discarded = o.hand.find((t) => t.id === base.tileId)!;
  const standing = { ...o, hand: o.hand.filter((t) => t !== discarded) };
  let live = 0,
    converted = 0,
    selfMass = 0,
    bigMass = 0,
    points = 0;
  const rules = getRuleSet('nanjing-open');
  for (const { index, unknown } of base.effectiveFaces) {
    const next = projectOrdinaryDraw(standing, index, discarded);
    const best = evaluateDiscards(next)[0]!;
    if (!best.legalUnknown) continue;
    converted += unknown;
    live += unknown * best.legalUnknown;
    const mask = best.legalWaits.reduce((m, w) => (w.unknown ? m | (1 << w.index) : m), 0);
    naturalWaits(
      next,
      next.hand.filter((t) => t.id !== best.tileId),
      mask,
      true,
      (i, self) => {
        if (!self) return;
        const mass = unknown * (4 - next.knownCounts[i]!);
        selfMass += mass;
        if (self.patterns.some((p) => p !== 'men-qing')) bigMass += mass;
        points +=
          mass *
          rules
            .getHuScoreTransfers({
              source: 'self-draw',
              drawSource: 'wall-head',
              playerCount: 4,
              winnerPlayerIndex: o.playerIndex,
              evaluation: self,
            })
            .reduce((n, t) => n + t.amount, 0);
      },
    );
  }
  const E = base.effectiveTileCount;
  return {
    E,
    Q: E ? live / E : 0,
    conversion: E ? converted / E : 0,
    bigShare: selfMass ? bigMass / selfMass : 0,
    receipt: selfMass ? points / selfMass : 0,
  };
}

export function sameWaits(a: Candidate, b: Candidate) {
  return (['legalWaits', 'discardWaits'] as const).every(
    (key) =>
      a[key].length === b[key].length &&
      a[key].every((w, i) => w.index === b[key][i]!.index && w.unknown <= b[key][i]!.unknown),
  );
}

export function defendBalanced(
  o: Parameters<typeof defendDiscard>[0],
  threats: Parameters<typeof defendDiscard>[1],
  baseline?: Parameters<typeof defendDiscard>[2],
  observe?: (branch: DefenseDiagnostic) => void,
) {
  const old = { ...defendDiscard(o, threats, baseline), strategy: name };
  if (observe) {
    if (threats.some((t) => t.lockedThird)) observe('locked-two');
    if (threats.some((t) => t.fourth)) observe('active-three');
    if (threats.some((t) => t.pure)) observe('three-pure');
    if (threats.some((t) => t.rack)) observe('global-rack');
  }
  if (old.chosen === old.baseline || !threats.some((t) => t.lockedThird)) return old;
  // Only the locked third-mouth component is removed. Keep every independent V1.3 defense.
  const attack = defendDiscard(
    o,
    threats.map((t) => (t.lockedThird ? { ...t, third: false } : t)),
    old.baseline,
  );
  const pool = o.knownCounts.reduce((n, k) => n + 4 - k, 0);
  const riskOf = (tile: AiObservation['hand'][number]) =>
    discardRisk(tile, o.knownCounts[faceIndex(tile)]!, threats, pool);
  const tiles = new Map(o.legalDiscards.map((t) => [t.id, t]));
  const tile = tiles.get(attack.chosen)!;
  const risk = riskOf(tile);
  if (risk.third <= old.risk.third) return old;
  const ranked = evaluateDiscards(o);
  const base = ranked.find((c) => faceIndex(tiles.get(c.tileId)!) === faceIndex(tile))!;
  const keep = (reason: string) => ({ ...old, chosen: tile.id, risk, reason });
  if (base.legalUnknown) {
    observe?.('live-wait');
    let choice = keep('保留合法活听');
    for (const c of ranked) {
      if (!sameWaits(base, c)) continue;
      const r = riskOf(tiles.get(c.tileId)!);
      if (
        r.third < choice.risk.third &&
        r.hard <= risk.hard &&
        r.fourth <= risk.fourth &&
        r.loss <= risk.loss
      )
        choice = { ...old, chosen: c.tileId, risk: r, reason: '等价听口降低第三嘴风险' };
    }
    return choice;
  }
  if (base.shanten === 1 && o.wallCount > 0) {
    observe?.('evaluated-one-away');
    const reason = classifyOneAway(oneAwayQuality(o, base));
    if (reason === '好型一向听') observe?.('good-one-away');
    if (reason === '可信大牌一向听') observe?.('valuable-one-away');
    if (reason !== '普通一向听') return keep(reason);
  }
  return old;
}

export const balancedStrategy: typeof defenseStrategy = {
  ...defenseStrategy,
  name,
  version: '1.3.1',
  choose: (o) => defendBalanced(o, o.threats).chosen,
};
export const balancedTurns: ReturnType<typeof defenseTurns> = defenseTurns(defendBalanced);
