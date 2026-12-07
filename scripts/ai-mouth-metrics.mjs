import { createAiObservation, evaluateDiscards } from '@nanjing-mahjong/game-core';
import { defendDiscard, publicThreats } from '../packages/game-core/dist/ai/defense.js';
import {
  defendBalanced,
  classifyOneAway,
  oneAwayQuality,
} from '../packages/game-core/dist/ai/balanced-defense.js';
import { projectedPengObservation } from '../packages/game-core/dist/ai/kong.js';
import { projectOrdinaryDraw } from '../packages/game-core/dist/ai/peng.js';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';

// Observe both frozen policies on precisely the input used to make the actual plan.
export function classifyMouth(game, seat, version, decision, planGame, chosen) {
  if (!['AI_V1_3', 'AI_V1_3_1'].includes(version)) return;
  const g = planGame ?? game,
    threats = publicThreats(g, seat);
  if (!threats.some((t) => t.lockedThird)) return;
  const o = planGame ? projectedPengObservation(g, seat) : createAiObservation(g, seat);
  const old = defendDiscard(o, threats, decision?.baseline);
  if (old.chosen === old.baseline) return;
  const attack = defendDiscard(
    o,
    threats.map((t) => (t.lockedThird ? { ...t, third: false } : t)),
    old.baseline,
  );

  // Risk of the attack tile under ALL threats, not its score after removing the lock.
  const risk = (tile) =>
    discardRisk(
      tile,
      o.knownCounts[faceIndex(tile)],
      threats,
      o.knownCounts.reduce((n, k) => n + 4 - k, 0),
    );
  const tile = o.hand.find((t) => t.id === attack.chosen),
    attackRisk = risk(tile).third;
  if (attackRisk <= old.risk.third) return;
  const next = defendBalanced(o, threats, old.baseline);
  if (chosen !== (version === 'AI_V1_3' ? old.chosen : next.chosen))
    throw Error('Shadow policy mismatch');
  const c = evaluateDiscards(o).find(
    (c) => faceIndex(o.hand.find((t) => t.id === c.tileId)) === faceIndex(tile),
  );
  let quality,
    routes = [];
  if (!c.legalUnknown && c.shanten === 1 && o.wallCount) quality = oneAwayQuality(o, c);
  const kind = c.legalUnknown
    ? '合法活听'
    : quality
      ? classifyOneAway(quality)
      : c.shanten >= 2
        ? '两向听以上'
        : '其他';
  if (kind === '可信大牌一向听') {
    const standing = { ...o, hand: o.hand.filter((t) => t !== tile) };
    for (const { index } of c.effectiveFaces) {
      const b = evaluateDiscards(projectOrdinaryDraw(standing, index, tile))[0];
      for (const w of b.legalWaits)
        if (w.unknown) routes.push(...w.patterns.filter((p) => p !== 'men-qing'));
    }
    routes = [...new Set(routes)];
  }
  return {
    seat,
    version,
    kind,
    quality,
    routes,
    plan: !!planGame,
    attack: attack.chosen,
    old: old.chosen,
    next: next.chosen,
    chosen,
    attackRisk,
    chosenRisk: risk(o.hand.find((t) => t.id === chosen)).third,
    reason: next.reason,
    targets: threats.filter((t) => t.lockedThird).map((t) => t.seat),
    ready: false,
  };
}
import { discardRisk } from '../packages/game-core/dist/ai/defense.js';
