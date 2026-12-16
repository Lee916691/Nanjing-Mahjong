import { forcedPackageTransfers } from '../rules/nanjing-open.js';
import { ordinaryTileFace } from '../hu.js';
import { inRack, threePure } from '../packages.js';
import type { GameState, HuPattern, OrdinaryHandTile, OrdinaryTileFace } from '../state.js';
import { chooseDiscard, evaluateDiscards } from './discard.js';
import {
  decideV12Discard,
  decideV12Reaction,
  kongStrategy,
  projectedPengObservation,
} from './kong.js';
import { createAiObservation } from './observation.js';
import type { AiObservation } from './observation.js';
import { publicMouth } from './peng.js';
import { faceIndex } from './shanten.js';

const group = (t: OrdinaryTileFace) => (t.category === 'wind' ? 'wind' : t.suit);

/** Same active marker as the room view. Never copy wait, opponent hand entities or private tracker. */
export function publicThreats(game: GameState, seat: number) {
  return game.players.flatMap((p, i) => {
    if (i === seat) return [];
    const rack = game.globalRacks?.[i];
    const pungs = p.melds.length >= 2;
    if (!pungs && !rack?.active) return [];
    const mouth = publicMouth({ melds: p.melds, playerIndex: i });
    const third =
      mouth.status === 'tracking' &&
      mouth.mouthCount === 2 &&
      (mouth.lockedPayerPlayerIndex === null || mouth.lockedPayerPlayerIndex === seat);
    const fourth = mouth.status === 'active' && mouth.payerPlayerIndex === seat;
    const groups = p.melds.map((m) => group(m.tiles[0]!));
    const suits = new Set(groups.filter((g) => g !== 'wind'));
    const suit = suits.size === 1 ? [...suits][0] : undefined;
    const mixed = groups.includes('wind');
    const flush =
      pungs &&
      suit &&
      (groups.filter((g) => g === suit).length >= 2 ||
        p.discardPile.filter((d) => d.tile.category === 'number' && d.tile.suit !== suit).length >=
          2)
        ? suit
        : undefined;
    const pure = threePure(p.melds);
    const packageCost = (...patterns: HuPattern[]) => {
      if (!p.flowers.length) patterns.push('no-flower');
      const softFlowerCount = p.melds.reduce(
        (n, m) =>
          n +
          Number(group(m.tiles[0]!) === 'wind') +
          (m.type === 'an-gang' ? 2 : Number(m.type !== 'peng')),
        0,
      );
      return forcedPackageTransfers(
        { patterns, hardFlowerCount: p.flowers.length, softFlowerCount },
        i,
        seat,
        game.players.length,
      ).reduce((n, t) => n + t.amount, 0);
    };
    return [
      {
        seat: i,
        third,
        lockedThird: third && mouth.lockedPayerPlayerIndex === seat,
        fourth,
        pure,
        fourthGroup: p.melds.length === 3,
        pureCost: pure ? packageCost('pure-one-suit') : 0,
        pureGlobalCost: pure ? packageCost('pure-one-suit', 'global-single-wait') : 0,
        rackCost: rack?.active ? packageCost('global-single-wait') : 0,
        rack: rack?.active ? ordinaryTileFace(rack.tile) : undefined,
        pungs,
        flush,
        mixed,
      },
    ];
  });
}

type Threats = ReturnType<typeof publicThreats>;
export function discardRisk(
  tile: OrdinaryTileFace,
  known: number,
  threats: Threats,
  unseenPool: number,
) {
  const unknown = 4 - known;
  // Number of unordered pairs among unseen physical copies. Zero rules out both peng and direct kong.
  const pairs = (unknown * (unknown - 1)) / 2;
  let third = 0,
    fourth = 0,
    hard = 0,
    soft = 0,
    loss = 0;
  for (const t of threats) {
    if (t.third) third += pairs;
    if (t.fourth) fourth += pairs;
    // Keep the entire pure range forbidden even when no unknown copies remain (sequence waits).
    // Count simultaneous payer exposures across seats, not twice for two packages of the same winner.
    const pure = t.pure === group(tile);
    const rack = unknown > 0 && t.rack && inRack(tile, { tile: t.rack, active: true });
    if (pure || rack) hard++;
    // Relative to a one-copy single wait. Four concealed tiles before the fourth meld:
    // expected matching pairs, scaled by unseenPool, are C(unknown,2)*4*3/(unseenPool-1).
    const claim = t.fourthGroup ? (pairs * 12) / Math.max(1, unseenPool - 1) : 0;
    const pureLoss = !pure
      ? 0
      : t.fourthGroup
        ? (tile.category === 'wind' ? unknown * t.pureGlobalCost : (unknown + 1) * t.pureCost) +
          claim * t.pureGlobalCost
        : unknown * t.pureGlobalCost;
    loss += Math.max(pureLoss, rack ? unknown * t.rackCost : 0);
    if (t.pungs) soft += unknown / 2;
    if (t.flush && (t.flush === group(tile) || (t.mixed && tile.category === 'wind'))) soft += 2;
  }
  return { third, fourth, hard, loss, soft: Math.min(4, soft) };
}

export function defendDiscard(o: AiObservation, threats: Threats, preferred?: string) {
  const baseline = preferred ?? chooseDiscard(o);
  const unseenPool = o.knownCounts.reduce((n, known) => n + 4 - known, 0);
  const choices = o.legalDiscards.map((tile) => ({
    tile,
    risk: discardRisk(tile, o.knownCounts[faceIndex(tile)]!, threats, unseenPool),
  }));
  const base = choices.find((x) => x.tile.id === baseline);
  if (!base) throw Error('Illegal defense baseline');
  const result = (choice: typeof base, reason: string) => ({
    strategy: 'AI_V1_3',
    baseline,
    chosen: choice.tile.id,
    risk: choice.risk,
    reason,
  });
  let allowed = choices.filter((c) => !c.risk.hard);
  if (!allowed.length) allowed = choices;
  for (const key of ['third', 'fourth', 'loss'] as const) {
    const min = Math.min(...allowed.map((c) => c.risk[key]));
    allowed = allowed.filter((c) => c.risk[key] === min);
  }
  if (allowed.includes(base) && allowed.every((c) => c.risk.soft >= base.risk.soft))
    return result(base, '保留原进攻弃牌');
  const byId = new Map(allowed.map((c) => [c.tile.id, c]));
  const legalDiscards = allowed.map((c) => c.tile);
  const ranked = evaluateDiscards({ ...o, legalDiscards });
  const best =
    (allowed.includes(base) &&
      ranked.find((c) => faceIndex(byId.get(c.tileId)!.tile) === faceIndex(base.tile))) ||
    ranked[0]!;
  let selected = allowed.includes(base) ? base : byId.get(best.tileId)!;
  if (best.shanten > 1) {
    // Ordinary risk costs at most four effective copies. Never trade a shanten step or live wait for it.
    const initialRisk = selected.risk.soft;
    let value = best.effectiveTileCount - initialRisk;
    for (const c of ranked) {
      const candidate = byId.get(c.tileId)!;
      const score = c.effectiveTileCount - candidate.risk.soft;
      if (
        c.shanten <= best.shanten &&
        c.legalUnknown >= best.legalUnknown &&
        candidate.risk.soft < initialRisk &&
        score > value
      ) {
        selected = candidate;
        value = score;
      }
    }
  }
  return result(
    selected,
    !allowed.includes(base)
      ? '避开或最小化承包风险'
      : selected === base
        ? '保留原进攻弃牌'
        : '同向听下减少普通大牌风险',
  );
}

const observe = (g: GameState, seat = g.currentPlayerIndex) => ({
  ...createAiObservation(g, seat),
  threats: publicThreats(g, seat),
});
export const defenseStrategy: Pick<typeof kongStrategy, 'name' | 'version' | 'peng'> & {
  observe: typeof observe;
  choose: (o: ReturnType<typeof observe>) => OrdinaryHandTile['id'];
} = {
  observe,
  peng: kongStrategy.peng,
  name: 'AI_V1_3',
  version: '1.3',
  choose: (o: AiObservation & { threats: Threats }) => defendDiscard(o, o.threats).chosen,
};

type WithDefense<T extends { analysis?: unknown }> = Omit<T, 'analysis'> & {
  analysis?:
    | T['analysis']
    | ReturnType<typeof defendDiscard>
    | { strategy: string; plannedDiscard: string; defense: ReturnType<typeof defendDiscard> };
};

export type DefenseDiagnostic =
  | 'locked-two'
  | 'active-three'
  | 'three-pure'
  | 'global-rack'
  | 'live-wait'
  | 'evaluated-one-away'
  | 'good-one-away'
  | 'valuable-one-away';
type ObserveDefense = (branch: DefenseDiagnostic) => void;

interface DefenseTurns {
  reaction(
    ...args: [...Parameters<typeof decideV12Reaction>, observe?: ObserveDefense]
  ): WithDefense<ReturnType<typeof decideV12Reaction>>;
  discard(
    ...args: [...Parameters<typeof decideV12Discard>, observe?: ObserveDefense]
  ): WithDefense<ReturnType<typeof decideV12Discard>>;
}
export function defenseTurns(
  defend: (
    ...args: [...Parameters<typeof defendDiscard>, observe?: ObserveDefense]
  ) => ReturnType<typeof defendDiscard>,
  react = decideV12Reaction,
): DefenseTurns {
  const reaction: DefenseTurns['reaction'] = (game, seat, random, debug, observe) => {
    const decision = react(game, seat, random, debug);
    if (!decision.plan) return decision;
    const threats = publicThreats(game, seat);
    if (!threats.length) return decision;
    const defense = defend(
      projectedPengObservation(game, seat),
      threats,
      decision.plan.tileId,
      observe,
    );
    const plan = { ...decision.plan, tileId: defense.chosen };
    return {
      ...decision,
      plan,
      analysis: debug
        ? {
            ...decision.analysis,
            strategy: defense.strategy,
            plannedDiscard: plan.tileId,
            defense,
          }
        : undefined,
    };
  };

  const discard: DefenseTurns['discard'] = (game, random, debug, plan, observe) => {
    const decision = decideV12Discard(game, random, debug, plan);
    if (decision.action.type !== 'DISCARD_TILE' || plan || decision.fallback) return decision;
    const threats = publicThreats(game, game.currentPlayerIndex);
    if (!threats.length) return decision;
    const defense = defend(createAiObservation(game), threats, decision.action.tileId, observe);
    return {
      action: { type: 'DISCARD_TILE' as const, tileId: defense.chosen },
      analysis: debug ? defense : undefined,
      fallback: undefined,
    };
  };
  return { reaction, discard };
}

const v13 = defenseTurns(defendDiscard);
export const decideV13Reaction: DefenseTurns['reaction'] = v13.reaction;
export const decideV13Discard: DefenseTurns['discard'] = v13.discard;
