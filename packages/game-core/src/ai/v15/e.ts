import { discardRisk, publicThreats } from '../defense.js';
import { createAiObservation } from '../observation.js';
import type { AiObservation } from '../observation.js';
import type { yuque142Turns } from '../offense.js';
import { faceIndex } from '../shanten.js';
import { compare as receipts } from './b.js';
import { compare as development } from './c.js';

type Turns = ReturnType<typeof yuque142Turns>;

function balance(
  o: AiObservation,
  threats: ReturnType<typeof publicThreats>,
  baseline: string,
  debug = false,
) {
  const wall = o.wallCount - 20 + o.visibleFlowers;
  if (wall < 8 || new Set(o.legalDiscards.map(faceIndex)).size > 10)
    return { chosen: baseline, reason: 'budget' };
  const ready = receipts(o, baseline, debug);
  if ('rows' in ready) return rank(o, threats, baseline, wall, ready);
  if (ready.reason !== 'not-ready' || o.melds.length > 2) return ready;
  const route = development(o, baseline);
  return 'rows' in route ? rank(o, threats, baseline, wall, route) : route;
}

function rank(
  o: AiObservation,
  threats: ReturnType<typeof publicThreats>,
  baseline: string,
  wall: number,
  result: Extract<
    ReturnType<typeof receipts> | ReturnType<typeof development>,
    { rows: unknown[] }
  >,
) {
  const stage = 'distance' in result ? 'C' : 'B';
  const penalty = (stage === 'B' ? 120 : 2) * (wall < 16 ? 2 : 1);
  const pool = o.knownCounts.reduce((n, k) => n + 4 - k, 0);
  const base = result.rows[0]!;
  if (base.tileId !== baseline) throw Error('Invalid E baseline');
  const rows = result.rows.map((row) => {
    const tile = o.legalDiscards.find((t) => t.id === row.tileId);
    if (!tile || !Number.isFinite(row.value)) throw Error('Invalid E candidate');
    const risk = discardRisk(tile, o.knownCounts[faceIndex(tile)]!, threats, pool);
    const score = row.value - risk.soft * penalty;
    if (!Number.isFinite(score)) throw Error('Invalid E score');
    return { ...row, risk, score };
  });
  const first = rows[0]!;
  let best = first;
  for (const row of rows) {
    if ('natural' in first && first.natural && !('natural' in row && row.natural)) continue;
    if (
      row.value > 0 &&
      row.value >= first.value &&
      row.score > best.score &&
      row.score - first.score > first.value * 0.1
    )
      best = row;
  }
  return {
    ...result,
    stage,
    rows,
    penalty,
    chosen: best.tileId,
    reason: best === first ? 'retain' : 'balance',
    delta: best.score - first.score,
  };
}
export function extend(previous: Turns): Turns {
  return {
    reaction: previous.reaction,
    discard(...args) {
      const old = previous.discard(...args),
        [g, , debug, plan] = args,
        seat = g.currentPlayerIndex;
      if (
        plan ||
        old.fallback ||
        old.action.type !== 'DISCARD_TILE' ||
        g.ruleSetId !== 'nanjing-open' ||
        g.players.length !== 4 ||
        g.legacyThreeMouth ||
        g.selfDrawProvenance?.source !== 'wall-head' ||
        g.players[seat]!.melds.length > 3 ||
        g.gangPackage.status === 'active' ||
        g.diHuDeclarations?.declarations.length ||
        g.specialDiscardTracking.windSequences[seat]!.winds.length >= 2 ||
        g.specialDiscardTracking.followDiscard?.followerCount === 2
      )
        return old;
      const threats = publicThreats(g, seat);
      if (!threats.length || threats.some((t) => t.third || t.fourth || t.pure || t.rack))
        return old;
      const baseline = old.action.tileId,
        result = balance(createAiObservation(g), threats, baseline, debug),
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
