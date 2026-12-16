import type { GameAction, ReactionResponseType } from '../actions.js';
import type { GameState, OrdinaryHandTile } from '../state.js';
import { getAvailableSelfDrawHu, getDiscardCandidates } from '../reducer.js';
import { createAiObservation } from './observation.js';
import type { AiObservation, PengObservation } from './observation.js';
import { chooseDiscard, evaluateDiscards } from './discard.js';

interface PengChoice {
  chosen: 'peng' | 'pass';
  plannedDiscard?: OrdinaryHandTile['id'];
  reason: string;
}

export interface DiscardStrategy {
  name: string;
  version: string;
  choose: (observation: AiObservation, random: () => number) => OrdinaryHandTile['id'];
  analyze?: typeof evaluateDiscards;
  priorityLabels?: readonly string[];
  reactionPriority?: readonly ReactionResponseType[];
  peng?: (observation: PengObservation) => PengChoice;
}

export const practiceStrategy: DiscardStrategy = {
  name: 'AI_V1_0_1',
  version: '1.0.1',
  choose: chooseDiscard,
  analyze: evaluateDiscards,
};

export type BotOptions =
  | {
      type: 'reaction';
      playerIndex: number;
      responses: readonly ReactionResponseType[];
      observation?: PengObservation;
    }
  | { type: 'di-hu'; playerIndex: number }
  | { type: 'self-draw'; playerIndex: number }
  | { type: 'discard'; observation: AiObservation };

export interface BotDecision {
  action: Extract<
    GameAction,
    { type: 'SUBMIT_REACTION' | 'SUBMIT_DI_HU_DECISION' | 'DECLARE_SELF_DRAW_HU' | 'DISCARD_TILE' }
  >;
  plan?: PengPlan;
  analysis?:
    | PengChoice
    | {
        strategy: string;
        hardFlowers: number;
        meldCount: number;
        candidates: ReturnType<typeof evaluateDiscards>;
        chosen: OrdinaryHandTile['id'];
        reason: string;
      }
    | {
        strategy: string;
        chosen: OrdinaryHandTile['id'];
        reason: string;
        claimedTileId: OrdinaryHandTile['id'];
        plannedDiscard: OrdinaryHandTile['id'];
        matchesPlan: true;
      };
}

export function decideBot(
  strategy: DiscardStrategy,
  options: BotOptions,
  random: () => number = Math.random,
  debug = false,
): BotDecision {
  let action: GameAction;
  let analysis;
  if (options.type === 'reaction') {
    const priority = strategy.reactionPriority ?? (['hu', 'ming-gang', 'peng', 'pass'] as const);
    let responseType = priority.find((t) => options.responses.includes(t));
    if (!responseType) throw new Error('No legal reaction');
    if (responseType === 'peng' && options.responses.includes('pass') && strategy.peng) {
      if (!options.observation) throw Error('Missing peng observation');
      const decision = strategy.peng(options.observation);
      responseType = decision.chosen;
      const plan = decision.plannedDiscard && {
        playerIndex: options.playerIndex,
        claimedTileId: options.observation.tile.id,
        tileId: decision.plannedDiscard,
      };
      return {
        action: {
          type: 'SUBMIT_REACTION',
          playerIndex: options.playerIndex,
          responseType,
        } as const,
        plan,
        analysis: debug ? decision : undefined,
      };
    }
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
      const labels = strategy.priorityLabels ?? [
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

export function decideReactionTurn(
  game: GameState,
  strategy: DiscardStrategy,
  playerIndex: number,
  random = Math.random,
  debug = false,
) {
  const window = game.reactionWindow;
  const responses = window?.availableReactions.find(
    (r) => r.playerIndex === playerIndex,
  )?.responseTypes;
  if (!window || !responses) throw Error('Missing legal reactions');
  const observation =
    strategy.peng &&
    responses.includes('peng') &&
    responses.includes('pass') &&
    !responses.includes('hu') &&
    !responses.includes('ming-gang') &&
    window.source === 'discard' &&
    window.discardedTile.category !== 'flower'
      ? {
          ...createAiObservation(game, playerIndex),
          tile: window.discardedTile,
          source: window.fromPlayerIndex,
        }
      : undefined;
  return decideBot(
    strategy,
    { type: 'reaction', playerIndex, responses, observation },
    random,
    debug,
  );
}

interface PengPlan {
  playerIndex: number;
  claimedTileId: OrdinaryHandTile['id'];
  tileId: OrdinaryHandTile['id'];
}

// Authoritative adapter. The policy receives only its own legal option or observation.
export function decideDiscardTurn(
  game: GameState,
  strategy = practiceStrategy,
  random = Math.random,
  debug = false,
  plan?: PengPlan,
): BotDecision & { fallback: string | undefined } {
  const playerIndex = game.currentPlayerIndex;
  if (getAvailableSelfDrawHu(game, playerIndex))
    return {
      ...decideBot(strategy, { type: 'self-draw', playerIndex }, random),
      fallback: undefined,
    };
  try {
    const latest = game.players[playerIndex]?.melds.at(-1);
    if (
      plan &&
      strategy.peng &&
      !game.selfDrawProvenance &&
      playerIndex === plan.playerIndex &&
      latest?.type === 'peng' &&
      latest.claimedTileId === plan.claimedTileId
    ) {
      if (!getDiscardCandidates(game).some((t) => t.id === plan.tileId))
        throw Error('Planned peng discard is illegal');
      return {
        action: { type: 'DISCARD_TILE', tileId: plan.tileId } as const,
        analysis: debug
          ? {
              strategy: strategy.name,
              chosen: plan.tileId,
              reason: '执行碰后计划弃牌',
              claimedTileId: plan.claimedTileId,
              plannedDiscard: plan.tileId,
              matchesPlan: true,
            }
          : undefined,
        fallback: undefined,
      };
    }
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
