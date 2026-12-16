import type { Meld } from '../../meld.js';
import { threePure } from '../../packages.js';
import { getAvailableAnGangs, getAvailableBuGangs, getAvailableSelfDrawHu } from '../../reducer.js';
import type { GameState, OrdinaryTileFace } from '../../state.js';
import { evaluateDiscards, standingShape } from '../discard.js';
import { createAiObservation, type AiObservation, type PengObservation } from '../observation.js';
import { projectOrdinaryDraw } from '../peng.js';
import { createRouteDistance } from '../peng-routes.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';
import {
  decideBot,
  decideDiscardTurn,
  decideReactionTurn,
  type DiscardStrategy,
} from '../strategy.js';
import { expectationStrategy } from '../tingfeng-expectation.js';

export type Route = {
  kind: 'ordinary' | 'all-pungs' | 'seven-pairs' | 'one-suit';
  suit?: number;
};
const ordinary: Route = { kind: 'ordinary' };
const group = (tile: OrdinaryTileFace) => Math.floor(faceIndex(tile) / 9);
export const compatible = (r: Route, t: OrdinaryTileFace) =>
  r.suit === undefined || group(t) === 3 || group(t) === r.suit;

export function distance(o: AiObservation, r: Route) {
  if (r.kind === 'ordinary') return createHandEvaluator(o.melds)(countFaces(o.hand));
  const groups = r.suit === undefined ? [0, 1, 2, 3] : [r.suit, 3];
  const kind = r.kind === 'seven-pairs' ? 'pair' : r.kind === 'all-pungs' ? 'pung' : 'ordinary';
  const { missing, improving } = createRouteDistance(o)(kind, groups);
  return { shanten: missing - 1, improving };
}

export function chooseRoute(o: AiObservation): Route {
  const counts = countFaces(o.hand);
  let pairs = 0,
    triples = o.melds.length,
    exactPairs = 0,
    easy = 0;
  for (const [i, n] of counts.entries()) {
    pairs += Math.floor(n / 2);
    if (n >= 3) triples++;
    if (n !== 2) continue;
    exactPairs++;
    if (o.knownCounts[i]! < 4 && (i >= 27 || [0, 1, 7, 8].includes(i % 9))) easy++;
  }
  let primary: Route = ordinary;
  if (!o.melds.length && pairs >= 5) primary = { kind: 'seven-pairs' };
  else if (triples && (exactPairs >= 3 || (o.melds.length && triples + exactPairs >= 4)))
    primary = { kind: 'all-pungs' };
  else if (!o.melds.length && exactPairs === 4)
    primary = { kind: easy >= 2 ? 'all-pungs' : 'seven-pairs' };
  const fixed = o.melds.map((m) => group(m.tiles[0]!));
  const sizes = [0, 0, 0, 0];
  for (const t of o.hand) sizes[group(t)]!++;
  for (const g of fixed) sizes[g]! += 3;
  let suit: number | undefined;
  for (let i = 0; i < 3; i++) {
    if (fixed.some((g) => g !== 3 && g !== i) || sizes[i]! + sizes[3]! < 10) continue;
    if (suit === undefined || sizes[i]! > sizes[suit]!) suit = i;
  }
  if (primary.kind !== 'ordinary') {
    const base = distance(o, primary).shanten;
    if (Number.isFinite(base)) {
      const combined = { ...primary, suit };
      return suit !== undefined && distance(o, combined).shanten === base ? combined : primary;
    }
  }
  if (suit !== undefined) {
    const flush: Route = { kind: 'one-suit', suit };
    if (Number.isFinite(distance(o, flush).shanten)) return flush;
  }
  return ordinary;
}

export function mayPeng(o: AiObservation, r: Route) {
  return (
    !o.diHuDeclaration &&
    r.kind !== 'seven-pairs' &&
    (r.kind !== 'ordinary' || o.flowers.length >= 4)
  );
}

export function afterPeng(o: PengObservation): AiObservation {
  const selected = o.hand
    .filter((t) => faceIndex(t) === faceIndex(o.tile))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 2);
  if (selected.length !== 2) throw Error('Missing pair for peng');
  const meld: Meld = {
    type: 'peng',
    id: 'candidate-peng',
    fromPlayerIndex: o.source,
    claimedTileId: o.tile.id,
    tiles: [...selected, o.tile],
  };
  const hand = o.hand.filter((t) => !selected.includes(t));
  return {
    ...o,
    hand,
    legalDiscards: hand,
    passHu: false,
    melds: [...o.melds, meld],
    allMelds: [...o.allMelds, meld],
  };
}

export function without(o: AiObservation, id: string) {
  return { ...o, hand: o.hand.filter((t) => t.id !== id) };
}

// Both the actual reaction and the projected speed bonus must survive the same
// mandatory discard. A structurally ready but dead or illegal wait is insufficient.
export function checkClaim(o: PengObservation, route: Route, before: number) {
  if (!mayPeng(o, route) || !compatible(route, o.tile)) return;
  const pure = threePure(o.melds);
  if (pure !== null && pure === (o.tile.category === 'wind' ? 'wind' : o.tile.suit))
    return { terminal: true as const };
  if (before <= 0) return;
  const after = afterPeng(o);
  const choices = new Map<string, number>();
  for (const row of evaluateDiscards(after)) {
    const target =
      route.kind === 'ordinary' ? row.shanten : distance(without(after, row.tileId), route).shanten;
    if (target < before && (target !== 0 || row.legalUnknown > 0)) choices.set(row.tileId, target);
  }
  if (choices.size) return { terminal: false as const, after, choices };
}

export function routePeng(o: PengObservation) {
  // The discard is already public. Reconstruct availability just before the offer.
  const knownCounts = o.knownCounts.slice();
  knownCounts[faceIndex(o.tile)]!--;
  const prior = { ...o, knownCounts };
  const route = chooseRoute(prior);
  const before = distance(prior, route).shanten;
  const result = standingShape(o).legalUnknown ? undefined : checkClaim(o, route, before);
  const plannedDiscard =
    result && !result.terminal
      ? analyze(result.after, true, route).find((c) => result.choices.has(c.tileId))!.tileId
      : undefined;
  const after = result?.terminal
    ? -1
    : plannedDiscard
      ? result?.choices?.get(plannedDiscard)
      : undefined;
  return {
    route,
    before,
    after,
    plannedDiscard,
    chosen: result ? ('peng' as const) : ('pass' as const),
    reason: result?.terminal
      ? '三清直接结算'
      : result
        ? '碰后目标向听降低'
        : '保听或没有符合目标的进向碰',
  };
}

function analyze(
  o: AiObservation,
  reuseProfiles = true,
  route = chooseRoute(o),
  selectRoute = chooseRoute,
) {
  const rows = expectationStrategy.analyze(o, reuseProfiles);
  const candidates = rows.map((row) => {
    const hand = without(o, row.tileId);
    const target = distance(hand, route);
    const counts = countFaces(hand.hand);
    const standingRoute = mayPeng(hand, route) ? selectRoute(hand) : route;
    const outs = o.knownCounts.flatMap((known, index) => {
      if (known === 4 || !(target.improving & (1 << index))) return [];
      let weight = 1;
      if (target.shanten > 0 && counts[index] === 2 && mayPeng(hand, route) && !row.legalUnknown) {
        const next = projectOrdinaryDraw(
          hand,
          index,
          o.hand.find((t) => t.id === row.tileId),
        );
        const offer = {
          ...hand,
          knownCounts: next.knownCounts,
          tile: next.hand.at(-1)!,
          source: (o.playerIndex + 1) % 4,
        };
        const same = standingRoute.kind === route.kind && standingRoute.suit === route.suit;
        const before = same ? target.shanten : distance(hand, standingRoute).shanten;
        if (
          checkClaim(offer, standingRoute, before) &&
          (same || checkClaim(offer, route, target.shanten))
        )
          weight = 4;
      }
      return [{ index, copies: 4 - known, weight }];
    });
    const rawOuts = outs.reduce((s, f) => s + f.copies, 0);
    const weightedOuts = outs.reduce((s, f) => s + f.copies * f.weight, 0);
    return { ...row, route, targetShanten: target.shanten, outs, rawOuts, weightedOuts };
  });
  const active =
    route.kind !== 'ordinary' ||
    candidates.some((c) => c.shanten === rows[0]?.shanten && c.weightedOuts > c.rawOuts);
  // V1.3 already sorted the rows. Keep its ordering for ties and plain hands.
  return candidates
    .map((c) => {
      const live = c.legalUnknown > 0;
      return {
        ...c,
        priorities: [
          Number(live),
          live || !active ? 0 : -c.targetShanten,
          live || !active ? 0 : c.weightedOuts,
          ...c.priorities,
        ],
      };
    })
    .sort((a, b) => {
      for (let i = 0; i < 3; i++) {
        const delta = b.priorities[i]! - a.priorities[i]!;
        if (delta) return delta;
      }
      return 0;
    });
}

export const routeStrategy = {
  name: 'TINGFENG_V1_4',
  version: 'tingfeng-1.4',
  priorityLabels: [
    '保留合法活听',
    '目标向听更低',
    '可碰进张按四倍计入',
    ...expectationStrategy.priorityLabels,
  ],
  peng: routePeng,
  analyze,
  choose(o: AiObservation) {
    const best = analyze(o)[0];
    if (!best) throw Error('No legal discard');
    return best.tileId;
  },
} satisfies DiscardStrategy;

export function createRouteTurns(strategy: DiscardStrategy) {
  return {
    diHu(_game: GameState, playerIndex: number) {
      return decideBot(strategy, { type: 'di-hu', playerIndex });
    },
    reaction(game: GameState, playerIndex: number, random = Math.random, debug = false) {
      const w = game.reactionWindow;
      const responses = w?.availableReactions.find(
        (r) => r.playerIndex === playerIndex,
      )?.responseTypes;
      if (
        w?.source === 'discard' &&
        responses?.includes('ming-gang') &&
        !responses.includes('hu') &&
        responses.includes('pass') &&
        w.discardedTile.category !== 'flower'
      ) {
        const o = createAiObservation(game, playerIndex);
        const route = chooseRoute(o);
        if (
          route.kind === 'seven-pairs' ||
          !compatible(route, w.discardedTile) ||
          standingShape(o).legalUnknown
        )
          return decideBot(strategy, { type: 'reaction', playerIndex, responses: ['pass'] });
      }
      return decideReactionTurn(game, strategy, playerIndex, random, debug);
    },
    discard(
      game: GameState,
      random = Math.random,
      debug = false,
      plan?: Parameters<typeof decideDiscardTurn>[4],
    ) {
      const playerIndex = game.currentPlayerIndex;
      if (getAvailableSelfDrawHu(game, playerIndex))
        return decideBot(strategy, { type: 'self-draw', playerIndex });
      const concealed = getAvailableAnGangs(game, playerIndex);
      const upgrades = getAvailableBuGangs(game, playerIndex);
      if (!plan && (concealed.length || upgrades.length)) {
        const o = createAiObservation(game);
        const route = chooseRoute(o);
        if (route.kind !== 'seven-pairs' && !evaluateDiscards(o).some((c) => c.legalUnknown)) {
          const tileFace = concealed.find((t) => compatible(route, t));
          if (tileFace)
            return { action: { type: 'DECLARE_AN_GANG', playerIndex, tileFace } as const };
          const upgrade = upgrades[0];
          if (upgrade)
            return {
              action: {
                type: 'DECLARE_BU_GANG',
                playerIndex,
                meldId: upgrade.targetMeldId,
              } as const,
            };
        }
      }
      return decideDiscardTurn(game, strategy, random, debug, plan);
    },
  };
}
export const routeTurns = createRouteTurns(routeStrategy);
