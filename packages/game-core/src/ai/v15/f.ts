import { discardRisk, publicThreats } from '../defense.js';
import { createAiObservation } from '../observation.js';
import type { AiObservation } from '../observation.js';
import type { yuque142Turns } from '../offense.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';

type Turns = ReturnType<typeof yuque142Turns>;
function compare(
  o: AiObservation,
  baseline: string,
  recent: number,
  threats: ReturnType<typeof publicThreats>,
) {
  const wall = o.wallCount - 20 + o.visibleFlowers;
  if (wall < 0 || wall > 24) return { chosen: baseline, reason: 'wall-budget' };
  const anchor = o.legalDiscards.find((t) => t.id === baseline),
    alternative = o.legalDiscards.find((t) => faceIndex(t) === recent);
  if (!anchor) throw Error('Illegal F baseline');
  if (
    !alternative ||
    anchor.category === 'wind' ||
    faceIndex(anchor) === recent ||
    o.knownCounts[faceIndex(anchor)]! > 2
  )
    return { chosen: baseline, reason: 'no-exposure' };
  const evaluate = createHandEvaluator(o.melds),
    pool = o.knownCounts.reduce((n, k) => n + 4 - k, 0);
  function row(tile: AiObservation['hand'][number]) {
    const { shanten, improving } = evaluate(countFaces(o.hand.filter((t) => t.id !== tile.id)));
    const effective = o.knownCounts.reduce((n, k, i) => n + (improving & (1 << i) ? 4 - k : 0), 0);
    const known = o.knownCounts[faceIndex(tile)]!,
      risk = discardRisk(tile, known, threats, pool).soft;
    if (![shanten, effective, risk].every(Number.isFinite)) throw Error('Invalid F estimate');
    return { tileId: tile.id, shanten, effective, risk, unknown: 4 - known };
  }
  const first = row(anchor),
    next = row(alternative);
  // The upstream discarder can still win. Only discount exposure to the two unchanged hands.
  const affordable =
    wall < 4
      ? next.shanten <= first.shanten + 1
      : next.shanten === first.shanten && 5 * next.effective >= 4 * first.effective;
  const change = first.shanten > 0 && affordable && next.risk <= first.risk;
  return {
    chosen: change ? next.tileId : baseline,
    reason: change ? 'recent-pass' : 'retain',
    wall,
    first,
    next,
  };
}
export function extend(previous: Turns): Turns {
  return {
    reaction: previous.reaction,
    discard(...args) {
      const old = previous.discard(...args),
        [g, , debug, plan] = args,
        seat = g.currentPlayerIndex,
        follow = g.specialDiscardTracking.followDiscard;
      if (
        plan ||
        old.fallback ||
        old.action.type !== 'DISCARD_TILE' ||
        g.ruleSetId !== 'nanjing-open' ||
        g.players.length !== 4 ||
        g.legacyThreeMouth ||
        g.selfDrawProvenance?.source !== 'wall-head' ||
        g.players[seat]!.melds.length > 2 ||
        g.gangPackage.status === 'active' ||
        g.diHuDeclarations?.declarations.length ||
        g.specialDiscardTracking.windSequences[seat]!.winds.length >= 2 ||
        !follow ||
        follow.expectedPlayerIndex !== seat ||
        follow.followerCount === 2
      )
        return old;
      const latest = g.players[(seat + 3) % 4]!.discardPile.at(-1),
        recent = faceIndex(follow.tileFace);
      if (
        !latest ||
        latest.claimedByMeldId ||
        faceIndex(latest.tile) !== recent ||
        !g.players[seat]!.hand.some((t) => faceIndex(t) === recent)
      )
        return old;
      const threats = publicThreats(g, seat);
      if (threats.some((t) => t.third || t.fourth || t.pure || t.rack)) return old;
      const baseline = old.action.tileId,
        result = compare(createAiObservation(g), baseline, recent, threats),
        { chosen, reason } = result;
      return {
        ...old,
        action: { ...old.action, tileId: chosen },
        attack: { baseline, report: { chosen, reason } },
        analysis: debug ? { baseline, ...result } : undefined,
      };
    },
  };
}
