import { getAvailableAnGangs, getAvailableBuGangs, getAvailableSelfDrawHu } from '../reducer.js';
import type { GameState } from '../state.js';
import { evaluateDiscards } from './discard.js';
import type { AiObservation } from './observation.js';
import {
  decideBot,
  decideDiscardTurn,
  decideReactionTurn,
  type DiscardStrategy,
} from './strategy.js';

function analyze(o: AiObservation, reuseProfiles = true) {
  // Discard the shared evaluator's ordering, including its hand-pattern tie breaks.
  const order = new Map(o.legalDiscards.map((tile, i) => [tile.id, i]));
  const rows = evaluateDiscards(o, reuseProfiles).map((row) => {
    const ready = row.shanten === 0;
    const copies = ready ? row.legalUnknown : row.effectiveTileCount;
    const faces = ready
      ? new Set(
          [...row.legalWaits, ...row.discardWaits].filter((w) => w.unknown).map((w) => w.index),
        ).size
      : row.effectiveFaceCount;
    return { ...row, priorities: [-row.shanten, copies, faces] };
  });
  return rows.sort((a, b) => {
    for (const [i, value] of a.priorities.entries()) {
      const difference = b.priorities[i]! - value;
      if (difference) return difference;
    }
    return order.get(a.tileId)! - order.get(b.tileId)!;
  });
}

export const tingfengStrategy = {
  name: 'TINGFENG_V1_0',
  version: 'tingfeng-1.0',
  reactionPriority: ['hu', 'ming-gang', 'pass'],
  priorityLabels: ['综合向听更低', '有效进张张数更多', '有效进张种数更多'],
  analyze,
  choose(o: AiObservation) {
    const best = analyze(o)[0];
    if (!best) throw Error('No legal discard');
    return best.tileId;
  },
} satisfies DiscardStrategy;

export function createTingfengTurns(strategy: DiscardStrategy) {
  return {
    diHu(_game: GameState, playerIndex: number) {
      return decideBot(strategy, { type: 'di-hu', playerIndex });
    },
    reaction(game: GameState, playerIndex: number) {
      return decideReactionTurn(game, strategy, playerIndex);
    },
    discard(
      game: GameState,
      random = Math.random,
      debug = false,
      plan?: Parameters<typeof decideDiscardTurn>[4],
    ) {
      if (plan && strategy.peng) return decideDiscardTurn(game, strategy, random, debug, plan);
      const playerIndex = game.currentPlayerIndex;
      if (getAvailableSelfDrawHu(game, playerIndex))
        return decideBot(strategy, { type: 'self-draw', playerIndex });
      const tileFace = getAvailableAnGangs(game, playerIndex)[0];
      if (tileFace) return { action: { type: 'DECLARE_AN_GANG', playerIndex, tileFace } as const };
      const upgrade = getAvailableBuGangs(game, playerIndex)[0];
      if (upgrade)
        return {
          action: { type: 'DECLARE_BU_GANG', playerIndex, meldId: upgrade.targetMeldId } as const,
        };
      return decideDiscardTurn(game, strategy, random, debug);
    },
  };
}
export const tingfengTurns = createTingfengTurns(tingfengStrategy);
