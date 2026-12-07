import type { GameAction, ReactionResponseType } from '../actions.js';
import { applyAction } from '../engine.js';
import { getWinningTileFaces, tileForFace } from '../hu.js';
import {
  createNanjingMahjongDeck,
  getAvailableAnGangs,
  getAvailableBuGangs,
  getAvailableDiHuDecision,
  getAvailableSelfDrawHu,
  isOrdinaryHandTile,
} from '../reducer.js';
import { FOUR_COPY_INDEXES } from '../state.js';
import type { GameState, MahjongTile, OrdinaryTileFace } from '../state.js';
import { evaluateDiscards, standingShape } from './discard.js';
import { createAiObservation } from './observation.js';
import type { AiObservation } from './observation.js';
import { targetRoutes } from './peng-routes.js';
import { pengStrategy } from './peng.js';
import { faceIndex } from './shanten.js';
import { decideDiscardTurn, decideReactionTurn } from './strategy.js';
import type { DiscardStrategy } from './strategy.js';

type KongAction = Extract<GameAction, { type: 'DECLARE_AN_GANG' | 'DECLARE_BU_GANG' }>;
type ReactionAction = Extract<GameAction, { type: 'SUBMIT_REACTION' }>;
type PengPlan = Parameters<typeof decideDiscardTurn>[4];

export const kongStrategy: DiscardStrategy = { ...pengStrategy, name: 'AI_V1_2', version: '1.2' };
const deck = createNanjingMahjongDeck();

/** Private referee sandbox: keep public facts plus this seat's hand and legal option. */
function project(
  game: GameState,
  seat: number,
  availability?: NonNullable<GameState['reactionWindow']>['availableReactions'][number],
) {
  const own = game.players[seat]!;
  const discards = game.players.flatMap((p) => p.discardPile);
  const known = new Set(
    [
      ...own.hand,
      ...own.melds.flatMap((m) => m.tiles),
      ...discards.map((d) => d.tile),
      ...game.players.flatMap((p) => p.flowers),
    ].map((t) => t.id),
  );
  const players = game.players.map((p, i) => {
    if (i === seat) return p;
    const melds = p.melds.map((m) => {
      const claim = discards.find((d) => d.claimedByMeldId === m.id)?.tile;
      const tiles = claim ? [claim] : [];
      for (const copy of FOUR_COPY_INDEXES) {
        if (tiles.length === m.tiles.length) break;
        const tile = tileForFace(m.tiles[0]!, copy);
        if (known.has(tile.id)) continue;
        known.add(tile.id);
        tiles.push(tile);
      }
      if (tiles.length !== m.tiles.length) throw Error('Invalid public meld counts');
      return { ...m, tiles, ...(m.type === 'an-gang' ? {} : { claimedTileId: tiles[0]!.id }) };
    });
    return {
      id: p.id,
      seat: p.seat,
      isDealer: p.isDealer,
      melds,
      discardPile: p.discardPile,
      flowers: p.flowers,
      hand: [],
      passHu: false,
      buGangDrawProvenance: [],
    };
  });
  const unseen = deck.filter((t) => !known.has(t.id));
  const wallCount = game.wall.length;
  const declaration = game.diHuDeclarations?.declarations.find((d) => d.playerIndex === seat);
  const rack = game.globalRacks?.[seat];
  const w = game.reactionWindow;
  const state: GameState = {
    players,
    wall: unseen.slice(0, wallCount),
    ruleSetId: game.ruleSetId,
    phase: game.phase,
    turnStage: game.turnStage,
    pendingAction: game.pendingAction,
    currentPlayerIndex: seat,
    dealerIndex: game.dealerIndex,
    lastDiscard: game.lastDiscard,
    nextMeldSequence: game.nextMeldSequence,
    pendingScoringEvents: game.pendingScoringEvents,
    handProgressFacts: game.handProgressFacts,
    specialDiscardTracking: game.specialDiscardTracking,
    gangPackage: game.gangPackage,
    threeMouthState: game.threeMouthState,
    legacyThreeMouth: game.legacyThreeMouth,
    diHuDeclarations: { status: 'closed', declarations: declaration ? [declaration] : [] },
    selfDrawProvenance:
      game.selfDrawProvenance?.playerIndex === seat ? game.selfDrawProvenance : undefined,
    globalRacks: rack ? { [seat]: rack } : undefined,
    ...(availability && w?.source === 'discard'
      ? {
          reactionWindow: {
            source: 'discard',
            fromSeat: w.fromSeat,
            fromPlayerIndex: w.fromPlayerIndex,
            discardedTile: w.discardedTile,
            status: 'open',
            availableReactions: [availability],
            responderOrder: [{ playerIndex: seat, seat: own.seat }],
            responses: [],
          },
        }
      : {}),
  };
  return { state, unseen, wallCount };
}

type Projection = ReturnType<typeof project>;
function simulate(game: GameState, action: KongAction | ReactionAction) {
  let state = applyAction(game, action);
  if (state === game) throw Error(`AI V1.2 simulation rejected ${action.type}`);
  // In counterfactuals no other seat claims. The real window still sees every real response.
  while (state.pendingAction.type === 'reaction') {
    const next = applyAction(state, {
      type: 'SUBMIT_REACTION',
      playerIndex: state.pendingAction.playerIndex!,
      responseType: 'pass',
    });
    if (next === state) throw Error('AI V1.2 simulation rejected pass');
    state = next;
  }
  if (state.reactionWindow?.status === 'awaiting-resolution') {
    const next = applyAction(state, { type: 'RESOLVE_REACTION_WINDOW' });
    if (next === state) throw Error('AI V1.2 simulation could not resolve response');
    state = next;
  }
  return state;
}

function income(before: GameState, after: GameState, seat: number) {
  return after.pendingScoringEvents
    .slice(before.pendingScoringEvents.length)
    .reduce(
      (total, event) =>
        event.transfers.reduce(
          (n, t) =>
            n +
            (t.toPlayerIndex === seat ? t.amount : 0) -
            (t.fromPlayerIndex === seat ? t.amount : 0),
          total,
        ),
      0,
    );
}

function colorDistance(o: AiObservation) {
  return Math.min(
    4,
    ...targetRoutes(o)
      .filter((r) => r.name !== 'all-pungs')
      .map((r) => r.shanten),
  );
}
function waits(o: AiObservation) {
  return getWinningTileFaces({ concealedTiles: o.hand, melds: o.melds })?.map(faceIndex) ?? [];
}
function afterDiscard(o: AiObservation, tileId: string): AiObservation {
  return { ...o, hand: o.hand.filter((t) => t.id !== tileId), passHu: false, legalDiscards: [] };
}

// ponytail: exchangeable ordinary faces plus representative one-/two-flower prefixes.
// The reducer, not this approximation of the wall distribution, plays each replacement chain.
function tailCases({ unseen, wallCount }: Projection) {
  const flowerTiles = unseen.filter((t) => !isOrdinaryHandTile(t));
  const ordinary = unseen.filter(isOrdinaryHandTile);
  const groups = new Map<number, typeof ordinary>();
  for (const tile of ordinary) {
    const key = faceIndex(tile);
    const copies = groups.get(key) ?? [];
    copies.push(tile);
    groups.set(key, copies);
  }
  const flowerCount = Math.min(wallCount, flowerTiles.length);
  const cases: { weight: number; tail: MahjongTile[] }[] = [];
  let prefix = 1;
  for (let n = 0; n <= Math.min(2, flowerCount, wallCount - 1); n++) {
    const more = (flowerCount - n) / (wallCount - n);
    const weight = prefix * (1 - more);
    let i = 0;
    if (weight > 0)
      for (const copies of groups.values()) {
        const flowers = Array.from(
          { length: n },
          (_, offset) => flowerTiles[(i + offset) % flowerTiles.length]!,
        );
        cases.push({
          weight: (weight * copies.length) / ordinary.length,
          tail: [copies[0]!, ...flowers],
        });
        i++;
      }
    prefix *= more;
  }
  if (prefix > 0 && flowerCount === wallCount)
    cases.push({ weight: prefix, tail: flowerTiles.slice(0, wallCount) });
  return cases;
}

function forecast(p: Projection, action: KongAction | ReactionAction, seat: number) {
  let weightSum = 0,
    net = 0,
    shanten = 0,
    live = 0,
    effective = 0,
    colors = 0,
    wins = 0,
    ready = 0;
  let anchor: AiObservation | undefined;
  const knownBefore = createAiObservation(p.state, seat).knownCounts;
  for (const { weight, tail } of tailCases(p)) {
    const ids = new Set(tail.map((t) => t.id));
    const wall = [
      ...p.unseen.filter((t) => !ids.has(t.id)).slice(0, p.wallCount - tail.length),
      ...tail,
    ];
    const branch = simulate({ ...p.state, wall }, action);
    const o = createAiObservation(branch, seat);
    const draw = branch.selfDrawProvenance?.tileId;
    const stood = draw ? afterDiscard(o, draw) : undefined;
    if (!anchor && stood) anchor = { ...stood, knownCounts: knownBefore };
    const hu = getAvailableSelfDrawHu(branch, seat);
    const best = evaluateDiscards(o)[0];
    const final = hu
      ? applyAction(branch, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: seat })
      : best
        ? applyAction(branch, { type: 'DISCARD_TILE', tileId: best.tileId })
        : branch;
    if ((hu || best) && final === branch)
      throw Error('AI V1.2 simulation rejected legal follow-up');
    const won = final.result?.type === 'win' || final.result?.type === 'package';
    // An immediate win still has a comparable post-claim standing hand when possible.
    const standing = best ? afterDiscard(o, best.tileId) : stood;
    const shape = best ?? (standing && standingShape(standing));
    weightSum += weight;
    net += weight * income(p.state, final, seat);
    wins += weight * Number(won);
    shanten += weight * (shape?.shanten ?? (won ? -1 : 5));
    live += weight * (shape?.legalUnknown ?? 0);
    effective += weight * (shape?.effectiveTileCount ?? 0);
    ready += weight * Number(!!shape?.legalUnknown || won);
    colors += weight * (standing ? colorDistance(standing) : 4);
  }
  if (!weightSum) throw Error('Missing public kong replacement cases');
  return {
    net: net / weightSum,
    shanten: shanten / weightSum,
    live: live / weightSum,
    effective: effective / weightSum,
    colors: colors / weightSum,
    wins: wins / weightSum,
    ready: ready / weightSum,
    waits: anchor ? waits(anchor) : [],
    anchorLive: anchor ? standingShape(anchor).legalUnknown : 0,
  };
}

type Forecast = ReturnType<typeof forecast>;
type DecisionAnalysis = ReturnType<typeof decideDiscardTurn>['analysis'];
type KongAnalysis = {
  strategy: string;
  chosen: KongAction | ReactionResponseType;
  reason: string;
  kong: Forecast;
  immediateHu?: number;
  plannedDiscard?: string;
};
const round = 1e-8;

function lateUpgrade(o: AiObservation, face: OrdinaryTileFace) {
  if (o.wallCount > 12 || face.category !== 'number' || face.rank < 2 || face.rank > 8)
    return false;
  const k = faceIndex(face);
  return [
    [-2, -1],
    [-1, 1],
    [1, 2],
  ].some((pair) =>
    pair.every(
      (offset) =>
        face.rank + offset >= 1 && face.rank + offset <= 9 && o.knownCounts[k + offset]! < 4,
    ),
  );
}

export function decideV12DiHu(game: GameState, seat: number) {
  if (!getAvailableDiHuDecision(game, seat)?.decisions.includes('declare'))
    throw Error('Missing legal di-hu decision');
  return {
    action: { type: 'SUBMIT_DI_HU_DECISION', playerIndex: seat, decision: 'declare' } as const,
  };
}

export function decideV12Reaction(
  game: GameState,
  seat: number,
  random = Math.random,
  debug = false,
):
  | ReturnType<typeof decideReactionTurn>
  | { action: ReactionAction; plan?: PengPlan; analysis?: KongAnalysis } {
  const w = game.reactionWindow;
  const availability = w?.availableReactions.find((r) => r.playerIndex === seat);
  if (
    w?.source !== 'discard' ||
    w.discardedTile.category === 'flower' ||
    !availability?.responseTypes.includes('ming-gang')
  )
    return decideReactionTurn(game, kongStrategy, seat, random, debug);
  const p = project(game, seat, availability);
  const makeAction = (responseType: ReactionResponseType): ReactionAction => ({
    type: 'SUBMIT_REACTION',
    playerIndex: seat,
    responseType,
  });
  const o = createAiObservation(p.state, seat);
  const pass = standingShape(o);
  const kong = forecast(p, makeAction('ming-gang'), seat);
  let immediateHu: number | undefined;
  let chosen: ReactionResponseType = 'ming-gang';
  let reason = '明杠保留结构并获得尾补与实时分';
  let plan: PengPlan;
  if (availability.responseTypes.includes('hu')) {
    const hu = simulate(p.state, makeAction('hu'));
    if (hu.result?.type !== 'win')
      throw Error('Legal discard hu did not settle in AI V1.2 simulation');
    immediateHu = income(p.state, hu, seat);
    // A nonterminal option needs a robust live anchor, time to use it, and competitive immediate equity.
    if (
      (kong.wins < 1 - round &&
        (p.wallCount <= 12 ||
          kong.anchorLive < 3 ||
          kong.live < 0.55 * pass.legalUnknown ||
          kong.ready < 0.85 ||
          kong.net < 0.5 * immediateHu)) ||
      (kong.wins >= 1 - round && kong.net < immediateHu)
    ) {
      chosen = 'hu';
      reason = '现胡实收更有把握，或明杠后的活听口不足';
    }
  } else {
    const pengState = availability.responseTypes.includes('peng')
      ? simulate(p.state, makeAction('peng'))
      : undefined;
    const best = pengState ? evaluateDiscards(createAiObservation(pengState, seat))[0] : undefined;
    const pengNet = pengState ? income(p.state, pengState, seat) : 0;
    const pengColor =
      best && pengState
        ? colorDistance(afterDiscard(createAiObservation(pengState, seat), best.tileId))
        : 4;
    if (
      (pengState?.result?.type === 'package' && pengNet > kong.net + round) ||
      (best &&
        kong.wins < 0.25 &&
        ((pass.shanten > 0 && best.legalUnknown >= 3 && kong.shanten > 0.35) ||
          (pengColor <= 1 &&
            kong.colors - pengColor >= 0.55 &&
            best.shanten <= kong.shanten + round) ||
          (kong.shanten - best.shanten >= 0.55 && best.effectiveTileCount >= kong.effective + 4)))
    ) {
      chosen = 'peng';
      reason = '碰可立即结算，或明显保留更好的结构、活听或染手路线';
      if (best)
        plan = { playerIndex: seat, claimedTileId: w.discardedTile.id, tileId: best.tileId };
    } else if (
      pass.legalUnknown >= 3 &&
      kong.wins < 0.25 &&
      kong.shanten > 0.6 &&
      kong.live < pass.legalUnknown / 2 &&
      (best?.legalUnknown ?? 0) < pass.legalUnknown / 2
    ) {
      chosen = 'pass';
      reason = '碰和明杠均明显损害现有活听';
    }
  }
  return {
    action: makeAction(chosen),
    plan,
    analysis: debug
      ? {
          strategy: kongStrategy.name,
          chosen,
          reason,
          kong,
          immediateHu,
          plannedDiscard: plan?.tileId,
        }
      : undefined,
  };
}

export function decideV12Discard(
  game: GameState,
  random = Math.random,
  debug = false,
  plan?: PengPlan,
): {
  action: ReturnType<typeof decideDiscardTurn>['action'] | KongAction;
  fallback?: string;
  analysis?: DecisionAnalysis | KongAnalysis;
} {
  const seat = game.currentPlayerIndex;
  const ordinary = () => decideDiscardTurn(game, kongStrategy, random, debug, plan);
  if (getAvailableSelfDrawHu(game, seat) || plan) return ordinary();
  const concealed = getAvailableAnGangs(game, seat);
  const upgrades = getAvailableBuGangs(game, seat);
  if (!concealed.length && !upgrades.length) return ordinary();
  const p = project(game, seat);
  const o = createAiObservation(p.state, seat);
  const best = evaluateDiscards(o)[0];
  if (!best) return ordinary();
  const baseline = afterDiscard(o, best.tileId);
  const lastDraw = p.state.selfDrawProvenance?.tileId;
  const originalWaits = lastDraw ? waits(afterDiscard(o, lastDraw)) : [];
  const beforeWaits = originalWaits.length ? originalWaits : waits(baseline);
  const beforeColors = colorDistance(baseline);
  const protectPairs =
    best.sevenPairs !== null && best.sevenPairs <= 1 && best.sevenPairs <= best.standard;
  const options: { action: KongAction; result: Forecast; rank: number; reason: string }[] = [];
  if (!protectPairs)
    for (const tileFace of concealed) {
      const action = { type: 'DECLARE_AN_GANG', playerIndex: seat, tileFace } as const;
      const result = forecast(p, action, seat);
      const sameWait =
        beforeWaits.length > 0 &&
        beforeWaits.length === result.waits.length &&
        beforeWaits.every((w) => result.waits.includes(w));
      const lostColor = beforeColors <= 1 && result.colors > beforeColors + 0.75;
      const stable = sameWait && p.wallCount > 12 && !lostColor;
      const good =
        result.shanten <= best.shanten + round &&
        !lostColor &&
        (!best.legalUnknown ||
          result.live >= Math.max(1, 0.7 * best.legalUnknown) ||
          (p.wallCount > 12 &&
            result.ready >= 0.8 &&
            result.live >= Math.max(1, 0.5 * best.legalUnknown) &&
            result.net >= 15));
      if (stable || good || (result.wins >= 0.35 && !lostColor))
        options.push({
          action,
          result,
          rank: stable ? 2 : 1,
          reason: stable ? '暗杠保留完整听牌集合' : '暗杠的结构、活牌和实际收益可接受',
        });
    }
  for (const { targetMeldId, tileFace } of upgrades) {
    if (lateUpgrade(o, tileFace)) continue;
    const action = { type: 'DECLARE_BU_GANG', playerIndex: seat, meldId: targetMeldId } as const;
    options.push({
      action,
      result: forecast(p, action, seat),
      rank: 1,
      reason: '未达到后期补杠的公开顺搭风险阈值',
    });
  }
  const selected = options.sort(
    (a, b) => b.rank - a.rank || b.result.net - a.result.net || b.result.live - a.result.live,
  )[0];
  if (!selected) return ordinary();
  return {
    action: selected.action,
    fallback: undefined,
    analysis: debug
      ? {
          strategy: kongStrategy.name,
          chosen: selected.action,
          reason: selected.reason,
          kong: selected.result,
        }
      : undefined,
  };
}

/** Reuse the isolated referee to obtain the real post-peng legal entities, without resolving opponents' private hands. */
export function projectedPengObservation(game: GameState, seat: number) {
  const option = game.reactionWindow?.availableReactions.find((r) => r.playerIndex === seat);
  if (!option?.responseTypes.includes('peng')) throw Error('Missing legal peng');
  const projected = project(game, seat, option);
  return createAiObservation(
    simulate(projected.state, { type: 'SUBMIT_REACTION', playerIndex: seat, responseType: 'peng' }),
    seat,
  );
}
