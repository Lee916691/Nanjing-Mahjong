import type { GameAction, ReactionResponseType } from '../actions.js';
import type { GameState, OrdinaryHandTile } from '../state.js';
import { getAvailableSelfDrawHu, getDiscardCandidates } from '../reducer.js';
import { createAiObservation } from './observation.js';
import type { AiObservation } from './observation.js';
import { chooseDiscard, evaluateDiscards } from './discard.js';

export interface DiscardStrategy {
  name: string;
  version: string;
  choose: (observation: AiObservation, random: () => number) => OrdinaryHandTile['id'];
  analyze?: typeof evaluateDiscards;
}

export const practiceStrategy: DiscardStrategy = {
  name: 'AI_V1_0_1',
  version: '1.0.1',
  choose: chooseDiscard,
  analyze: evaluateDiscards,
};

export type BotOptions =
  | { type: 'reaction'; playerIndex: number; responses: readonly ReactionResponseType[] }
  | { type: 'di-hu'; playerIndex: number }
  | { type: 'self-draw'; playerIndex: number }
  | { type: 'discard'; observation: AiObservation };

export function decideBot(
  strategy: DiscardStrategy,
  options: BotOptions,
  random: () => number = Math.random,
  debug = false,
) {
  let action: GameAction;
  let analysis;
  if (options.type === 'reaction') {
    const responseType = (['hu', 'ming-gang', 'peng', 'pass'] as const).find((t) =>
      options.responses.includes(t),
    );
    if (!responseType) throw new Error('No legal reaction');
    action = { type: 'SUBMIT_REACTION', playerIndex: options.playerIndex, responseType };
  } else if (options.type === 'di-hu')
    action = { type: 'SUBMIT_DI_HU_DECISION', playerIndex: options.playerIndex, decision: 'pass' };
  else if (options.type === 'self-draw')
    action = { type: 'DECLARE_SELF_DRAW_HU', playerIndex: options.playerIndex };
  else {
    const o = options.observation;
    const candidates = debug ? strategy.analyze?.(o) : undefined;
    const tileId = strategy.choose(o, random);
    if (!o.legalDiscards.some((t) => t.id === tileId)) throw new Error('Illegal AI discard');
    action = { type: 'DISCARD_TILE', tileId };
    if (candidates) {
      const labels = [
        '综合向听更低',
        '可合法胡牌的未知实体更多',
        '结构有效实体更多',
        '结构有效种数更多',
        '活自摸听口种数更多',
        '七对向听更低',
        '刻子潜力更高',
        '清混一色潜力更高',
        '听口的合法牌型数更多',
      ];
      const first = candidates[0]!,
        second = candidates[1];
      const difference = second
        ? first.priorities.findIndex((v, i) => v !== second.priorities[i])
        : -1;
      analysis = {
        strategy: strategy.name,
        hardFlowers: o.flowers.length,
        meldCount: o.melds.length,
        candidates,
        chosen: tileId,
        reason: second ? (labels[difference] ?? '完全平分，按手牌顺序') : '唯一可弃牌面',
      };
    }
  }
  return { action, analysis };
}

// Authoritative adapter. The policy receives only its own legal option or observation.
export function decideDiscardTurn(
  game: GameState,
  strategy = practiceStrategy,
  random = Math.random,
  debug = false,
) {
  const playerIndex = game.currentPlayerIndex;
  if (getAvailableSelfDrawHu(game, playerIndex))
    return {
      ...decideBot(strategy, { type: 'self-draw', playerIndex }, random),
      fallback: undefined,
    };
  try {
    return {
      ...decideBot(
        strategy,
        { type: 'discard', observation: createAiObservation(game) },
        random,
        debug,
      ),
      fallback: undefined,
    };
  } catch (error) {
    const tile = getDiscardCandidates(game)[0];
    if (!tile) throw error;
    return {
      action: { type: 'DISCARD_TILE', tileId: tile.id } as const,
      analysis: undefined,
      fallback: String(error),
    };
  }
}
