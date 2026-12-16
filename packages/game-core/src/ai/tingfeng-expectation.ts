import type { AiObservation } from './observation.js';
import type { DiscardStrategy } from './strategy.js';
import { createTingfengTurns } from './tingfeng.js';
import { noRetreatStrategy } from './tingfeng-search.js';
import { type Branch, lookAhead, remainingDraws } from './tingfeng-speed.js';

export function estimateWinTurns(
  pool: number,
  branches: readonly Pick<Branch, 'copies' | 'width'>[],
) {
  if (pool < 2) return null;
  let liveOuts = 0;
  // Group equal widths so the face order cannot break a tie.
  const byWidth: number[] = [];
  for (const { copies, width } of branches) {
    if (!width) continue;
    liveOuts += copies;
    byWidth[width] = (byWidth[width] ?? 0) + copies;
  }
  if (!liveOuts) return null;
  const beforeReady = pool / liveOuts;
  // Only after tenpai do we count one own draw plus three opponents' discards.
  const afterReady =
    byWidth.reduce((sum, copies, width) => sum + (copies * (pool - 1)) / (4 * width), 0) / liveOuts;
  return { liveOuts, beforeReady, afterReady, total: beforeReady + afterReady };
}

function analyze(o: AiObservation, reuseProfiles = true) {
  const rows = noRetreatStrategy.analyze(o, reuseProfiles);
  const turns = remainingDraws(o);
  const compare = rows[0]?.shanten === 1 && turns > 0 && !o.diHuDeclaration;
  const pool = o.knownCounts.reduce((sum, known) => sum + 4 - known, 0);
  const candidates = rows.map((row) => {
    // V1.2.1 skips lookahead with just one draw left. Ron is still possible.
    const eligible = compare && row.shanten === 1;
    const lookahead = eligible
      ? (row.lookahead ?? lookAhead(o, row, turns, reuseProfiles))
      : row.lookahead;
    const expectation = eligible && lookahead ? estimateWinTurns(pool, lookahead.advances) : null;
    const priorities = [
      Number(expectation !== null),
      -(expectation?.total ?? 0),
      ...row.priorities,
    ];
    return { ...row, lookahead, expectation, priorities };
  });
  // Only minimum-shanten rows can receive an estimate. Stable ties keep V1.2.1 order.
  return candidates.sort(
    (a, b) => b.priorities[0]! - a.priorities[0]! || b.priorities[1]! - a.priorities[1]!,
  );
}

export const expectationStrategy = {
  ...noRetreatStrategy,
  name: 'TINGFENG_V1_3',
  version: 'tingfeng-1.3',
  priorityLabels: ['可进合法活听', '预计胡牌巡数更少', ...noRetreatStrategy.priorityLabels],
  analyze,
  choose(o: AiObservation) {
    const best = analyze(o)[0];
    if (!best) throw Error('No legal discard');
    return best.tileId;
  },
} satisfies DiscardStrategy;

export const expectationTurns = createTingfengTurns(expectationStrategy);
