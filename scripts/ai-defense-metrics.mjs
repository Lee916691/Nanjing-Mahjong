import {
  applyAction,
  createAiObservation,
  evaluateDiscards,
  chooseDiscard,
} from '@nanjing-mahjong/game-core';
import { publicThreats, discardRisk } from '../packages/game-core/dist/ai/defense.js';
import { inRack } from '../packages/game-core/dist/packages.js';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';

const add = (d, k, n = 1) => {
  d[k] = (d[k] ?? 0) + n;
};
export function observeTransition(before, after, stats) {
  if (before.threeMouthState !== after.threeMouthState)
    after.threeMouthState.forEach((m, i) => {
      if (m.status === 'active' && before.threeMouthState[i]?.status !== 'active')
        add(stats[m.payerPlayerIndex].defense, 'lockedThree');
    });
  for (const e of after.pendingScoringEvents) {
    const m = e.threeMouthResolution;
    if (m && m.triggerSource.startsWith('discard-')) {
      const self = m.triggerPlayerIndex === m.payerPlayerIndex;
      if (m.forcedBasePattern !== (self ? 'global-single-wait' : 'all-pungs'))
        throw Error('Three-mouth payer/trigger mismatch');
      add(stats[m.triggerPlayerIndex].defense, self ? 'payerGlobal' : 'otherPungs');
    }
    if (e.type === 'hu-resolved' && e.source === 'discard' && !e.packageKind && !m) {
      for (const t of e.transfers) add(stats[t.fromPlayerIndex].defense, 'ordinaryLoss', t.amount);
    }
  }
}
export function observeDiscard(
  game,
  after,
  seat,
  version,
  plan,
  oldPlan,
  action,
  hand,
  step,
  stats,
) {
  const d = stats[seat].defense,
    ts = publicThreats(game, seat);
  if (!ts.length) return;
  const defensePolicy = version === 'AI_V1_3' || version === 'AI_V1_3_1',
    o = createAiObservation(game, seat),
    tiles = o.legalDiscards;
  const chosen = action.tileId,
    base = !defensePolicy ? chosen : plan ? (oldPlan?.baseline ?? chosen) : chooseDiscard(o);
  const threat = (key) => ts.some((t) => t[key]);
  if (ts.some((t) => t.third && game.threeMouthState[t.seat]?.lockedPayerPlayerIndex === seat))
    add(d, 'lockedTwo');
  if (threat('third')) {
    add(d, 'thirdOpportunity');
    if (version === 'AI_V1_3') add(d, 'highDefense');
  }
  if (threat('pungs')) add(d, 'pungs');
  if (ts.some((t) => t.flush && t.mixed)) add(d, 'mixed');
  if (ts.some((t) => t.flush && !t.mixed)) add(d, 'flush');
  if (threat('pure')) add(d, 'pureOpportunity');
  if (threat('rack')) add(d, 'rackOpportunity');
  let baseTags, chosenTags;
  for (const tile of tiles) {
    const known = o.knownCounts[faceIndex(tile)],
      group = tile.category === 'wind' ? 'wind' : tile.suit;
    const pure = ts.some((t) => t.pure === group),
      rackScope = ts.some((t) => t.rack && inRack(tile, { active: true, tile: t.rack })),
      rack = rackScope && known < 4;
    if (pure) add(d, 'pureCandidates');
    if (rack) add(d, 'rackCandidates');
    if (rackScope && known === 4) add(d, 'rackReleased');
    if (tile.id === base) baseTags = { tile, pure, rack };
    if (tile.id === chosen) chosenTags = { tile, pure, rack };
  }
  if (base === chosen) return;
  const pool = o.knownCounts.reduce((n, k) => n + 4 - k, 0),
    risk = ({ tile }) => discardRisk(tile, o.knownCounts[faceIndex(tile)], ts, pool);
  const old = risk(baseTags),
    now = risk(chosenTags),
    reasons = [];
  if (baseTags.pure && (!chosenTags.pure || now.loss < old.loss)) reasons.push('pure');
  if (baseTags.rack && (!chosenTags.rack || now.loss < old.loss)) reasons.push('rack');
  if (now.third < old.third) reasons.push('third');
  if (now.fourth < old.fourth) reasons.push('fourth');
  if (!reasons.length)
    reasons.push(
      now.soft < old.soft && old.loss === now.loss && old.hard === now.hard
        ? 'ordinary'
        : 'packageTradeoff',
    );
  for (const r of reasons) add(d, 'change/' + r);
  if (threat('third')) {
    const available = (g) =>
      g.reactionWindow?.availableReactions?.some(
        (r) =>
          ts.some((t) => t.third && t.seat === r.playerIndex) &&
          r.responseTypes.some((k) => k === 'peng' || k === 'ming-gang'),
      );
    if (!available(after) && available(applyAction(game, { type: 'DISCARD_TILE', tileId: base })))
      add(d, 'avoidedThirdOffer');
  }
  const candidates = evaluateDiscards(o);
  const shape = ({ tile }) => {
    const c = candidates.find(
      (x) => faceIndex(o.hand.find((t) => t.id === x.tileId)) === faceIndex(tile),
    );
    return [c.shanten, c.effectiveTileCount];
  };
  return {
    hand,
    step,
    seat,
    plan: !!plan,
    base,
    chosen,
    reasons,
    baseShape: shape(baseTags),
    chosenShape: shape(chosenTags),
    old,
    now,
    wall: o.wallCount,
    tiles: o.hand.map((t) => t.id),
    legal: tiles.map((t) => t.id),
    threats: ts,
  };
}
export function finishChanges(changes, result, net, stats) {
  for (const c of changes) {
    c.net = net;
    c.result = result;
    c.direct =
      result.type === 'win' &&
      result.source === 'discard' &&
      (result.triggerPlayerIndex ?? result.payerPlayerIndex) === c.seat &&
      result.winningTile.id === c.chosen;
    if (c.direct) for (const r of c.reasons) add(stats[c.seat].defense, 'direct/' + r);
  }
}
