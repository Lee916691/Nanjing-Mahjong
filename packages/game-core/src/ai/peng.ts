import { tileForFace } from '../hu.js';
import type { Meld } from '../meld.js';
import { forcedPatterns, inRack, threePure } from '../packages.js';
import {
  advanceThreeMouthForAnGang,
  advanceThreeMouthForExternalMouth,
  createInitialThreeMouthState,
  createNanjingMahjongDeck,
  nextPlayerIndex,
} from '../reducer.js';
import { getRuleSet } from '../rules/index.js';
import { forcedPackageTransfers, huPayment } from '../rules/nanjing-open.js';
import { FOUR_COPY_INDEXES } from '../state.js';
import type { HuEvaluation, HuPattern, OrdinaryHandTile, ThreeMouthPlayerState } from '../state.js';
import { chooseDiscard, evaluateDiscards, faces, naturalWaits } from './discard.js';
import type { AiObservation, PengObservation } from './observation.js';
import { targetRoutes } from './peng-routes.js';
import { countFaces, createHandEvaluator, faceIndex } from './shanten.js';
import type { DiscardStrategy } from './strategy.js';

const rules = getRuleSet('nanjing-open');
const flowers = createNanjingMahjongDeck().filter((t) => t.category === 'flower');
const model = {
  remainingFraction: 0.6, // Expect a hand to end before wall exhaustion.
  discardOffer: 0.25, // One opponent's draw is a quarter of a self-draw opportunity.
  stageDiscount: 0.45, // Each unsearched improvement still needs another productive turn.
  opponentSurvival: 0.98, // Chance each intervening opponent leaves the hand running.
  futureClaim: 0.2, // Additional discount per still missing public meld.
  tieMargin: 0.25, // Score points, below the smallest ordinary flower increment.
};
const total = (values: readonly { amount: number }[]) => values.reduce((s, v) => s + v.amount, 0);
const faceGroup = (tile: OrdinaryHandTile) => (tile.category === 'wind' ? 'wind' : tile.suit);
const liveFaces = (o: AiObservation, mask: number) =>
  o.knownCounts.flatMap((n, i) => (mask & (1 << i) && n < 4 ? [{ index: i, unknown: 4 - n }] : []));
const mass = (faces: readonly { unknown: number }[]) => faces.reduce((s, f) => s + f.unknown, 0);
const hit = (n: number, pool: number, draws: number) =>
  pool && draws > 0 ? 1 - (1 - Math.min(1, n / pool)) ** draws : 0;

// P(at least k flowers before the nth ordinary tile) equals a hypergeometric tail
// in the first n+k-1 positions. Track only 0..k-1 flowers; discarded mass is success.
export function flowerChance(hard: number, remaining: number, wall: number, draws: number) {
  const k = 4 - hard;
  if (k <= 0) return 1;
  if (draws <= 0 || remaining < k || wall < k) return 0;
  function chance(n: number) {
    if (n === 0) return 0;
    let below = Array<number>(k).fill(0);
    below[0] = 1;
    for (let i = 0; i < Math.min(wall, n + k - 1); i++) {
      const next = Array<number>(k).fill(0);
      for (const [j, v] of below.entries()) {
        if (!v) continue;
        const p = (remaining - j) / (wall - i);
        next[j]! += v * (1 - p);
        if (j + 1 < k) next[j + 1]! += v * p;
      }
      below = next;
    }
    return Math.max(0, Math.min(1, 1 - below.reduce((a, b) => a + b, 0)));
  }
  const n = Math.floor(draws);
  return chance(n) + (draws - n) * (chance(n + 1) - chance(n));
}

export function publicMouth(o: Pick<AiObservation, 'melds' | 'playerIndex'>) {
  let state = createInitialThreeMouthState();
  for (const m of o.melds)
    state =
      m.type === 'an-gang'
        ? advanceThreeMouthForAnGang(state, o.playerIndex)
        : advanceThreeMouthForExternalMouth(state, o.playerIndex, m.fromPlayerIndex!);
  return state[o.playerIndex]!;
}
function fixedSoft(o: AiObservation) {
  return o.melds.reduce(
    (s, m) =>
      s +
      Number(m.tiles[0]!.category === 'wind') +
      (m.type === 'an-gang' ? 2 : Number(m.type !== 'peng')),
    0,
  );
}
function packagePoints(
  o: AiObservation,
  patterns: readonly HuPattern[],
  hard = o.flowers.length,
  soft = fixedSoft(o),
) {
  return total(
    forcedPackageTransfers(
      { patterns, hardFlowerCount: hard, softFlowerCount: soft },
      o.playerIndex,
      nextPlayerIndex(o.playerIndex),
    ),
  );
}

function environment(o: AiObservation, offset: number) {
  const remainingFlowers = Math.min(o.wallCount, flowers.length - o.visibleFlowers);
  const ordinaryWall = o.wallCount - remainingFlowers;
  const pool = ordinaryWall + o.opponentHandCount;
  // Fractional final turn interpolates over the uncertain stopping point.
  const turns = (wall: number) =>
    Math.min(
      Math.ceil(Math.max(0, wall - offset) / 4),
      Math.max(0, (wall * model.remainingFraction + 3 - offset) / 4),
    );
  const draws = turns(ordinaryWall);
  const flowerDraws = turns(o.wallCount);
  const probability = flowerChance(
    o.flowers.length,
    remainingFlowers,
    o.wallCount,
    ordinaryWall ? Math.min(draws, ordinaryWall) : Math.min(flowerDraws, o.wallCount),
  );
  const opponentDraws = Math.max(0, ordinaryWall * model.remainingFraction - draws);
  const maxDraws = Math.ceil(Math.max(0, ordinaryWall - offset) / 4);
  return {
    remainingFlowers,
    pool,
    draws,
    opponentDraws,
    maxDraws,
    offset,
    flowerChance: probability,
  };
}
type Environment = ReturnType<typeof environment>;
interface Outcome {
  index: number;
  conditional: boolean;
  mass: number;
  points: number;
  selfMass: number;
  selfPoints: number;
  patterns: readonly HuPattern[];
  standard: boolean;
}

function waitValue(
  o: AiObservation,
  mask: number,
  env: Environment,
  mouth: ThreeMouthPlayerState,
  rack?: OrdinaryHandTile,
) {
  const outcomes: Outcome[] = [];
  const pure = threePure(o.melds);
  function score(
    index: number,
    self: HuEvaluation | null,
    discard: HuEvaluation | false | null,
    conditional: boolean,
  ) {
    const unknown = 4 - o.knownCounts[index]!;
    if (!unknown || !self) return;
    const common = { playerCount: 4, winnerPlayerIndex: o.playerIndex };
    const tile = tileForFace(faces[index]!, 1);
    const natural = (evaluation: HuEvaluation, isSelf: boolean, payer: number) => {
      const p = evaluation.patterns;
      const forced = (global: boolean, forcePure = false) =>
        packagePoints(
          o,
          forcedPatterns(p, global, forcePure),
          evaluation.hardFlowerCount,
          evaluation.softFlowerCount,
        );
      if (mouth.status === 'active' && p.includes('all-pungs'))
        return forced(isSelf || payer === mouth.payerPlayerIndex);
      if (!isSelf && pure && (pure === 'wind' || p.includes('pure-one-suit')))
        return pure === 'wind' || p.includes('all-pungs')
          ? forced(true, pure === 'wind')
          : packagePoints(o, p, evaluation.hardFlowerCount, evaluation.softFlowerCount);
      if (
        !isSelf &&
        rack &&
        p.includes('global-single-wait') &&
        inRack(tile, { tile: rack, active: true })
      )
        return packagePoints(o, p, evaluation.hardFlowerCount, evaluation.softFlowerCount);
      return total(
        rules.getHuScoreTransfers(
          isSelf
            ? { ...common, evaluation, source: 'self-draw', drawSource: 'wall-head' }
            : { ...common, evaluation, source: 'discard', payerPlayerIndex: payer },
        ),
      );
    };
    const selfPoints = unknown * natural(self, true, o.playerIndex);
    let points = selfPoints;
    let mass = unknown;
    if (discard)
      for (let payer = 0; payer < 4; payer++)
        if (payer !== o.playerIndex) {
          points += unknown * model.discardOffer * natural(discard, false, payer);
          mass += unknown * model.discardOffer;
        }
    outcomes.push({
      index,
      conditional,
      points,
      mass,
      selfMass: unknown,
      selfPoints,
      patterns: self.patterns,
      standard: self.structure.type === 'standard',
    });
  }
  let blocked = 0;
  const waits = naturalWaits(o, o.hand, mask, o.passHu, (i, s, d) => {
    if (!s) blocked |= 1 << i;
    else score(i, s, d, false);
  });
  if (blocked && env.flowerChance > 0) {
    naturalWaits({ ...o, flowers: flowers.slice(0, 4) }, o.hand, blocked, o.passHu, (i, s, d) =>
      score(i, s, d, true),
    );
  }
  return { ...waits, outcomes, ...readyEstimate(outcomes, env) };
}

function readyEstimate(outcomes: readonly Outcome[], env: Environment) {
  const estimate = (fourFlowers: boolean) => {
    const applicable = outcomes.filter((r) => fourFlowers || !r.conditional);
    const self = applicable.reduce((s, r) => s + r.selfMass, 0),
      other = applicable.reduce((s, r) => s + (r.mass - r.selfMass) / 3, 0);
    const opportunities = self * env.draws + other * env.opponentDraws;
    if (!opportunities) return { ability: 0, value: 0 };
    const weighted = applicable.reduce(
      (s, r) => s + r.selfPoints * env.draws + ((r.points - r.selfPoints) * env.opponentDraws) / 3,
      0,
    );
    const miss =
      (1 - hit(self, env.pool, env.draws)) * (1 - hit(other, env.pool, env.opponentDraws));
    return { ability: 1 - miss, value: ((1 - miss) * weighted) / opportunities };
  };
  const current = estimate(false),
    qualified = estimate(true),
    p = env.flowerChance;
  const ability = (1 - p) * current.ability + p * qualified.ability;
  const value = (1 - p) * current.value + p * qualified.value;
  return { ability, value, reward: ability ? value / ability : 0 };
}

function routeEstimate(
  o: AiObservation,
  env: Environment,
  name: 'standard' | 'seven-pairs' | 'pure-one-suit' | 'mixed-one-suit' | 'all-pungs',
  distance: number,
  mask: number,
) {
  const effective = liveFaces(o, mask);
  const closed = o.melds.every((m) => m.type !== 'peng');
  const gate = name === 'standard' && !closed ? env.flowerChance : 1;
  const patterns: HuPattern[] = closed ? ['men-qing'] : [];
  if (name !== 'standard') patterns.push(name);
  const hard = name === 'standard' && !closed ? Math.max(4, o.flowers.length) : o.flowers.length;
  const softFlowerCount = fixedSoft(o);
  const payment = (patterns: HuPattern[]) =>
    huPayment({ patterns, hardFlowerCount: hard, softFlowerCount });
  const base = payment(patterns);
  // Unknown future soft flowers are excluded. No-flower survives only paths with no new flower.
  const noFlower =
    o.flowers.length === 0 && hard === 0
      ? (1 - flowerChance(3, env.remainingFlowers, o.wallCount, env.draws)) *
        (payment([...patterns, 'no-flower']) - base)
      : 0;
  // A self-draw collects three separately rounded payments; each discard collects one.
  const reward = ((base + noFlower) * (3 + 3 * model.discardOffer)) / (1 + 3 * model.discardOffer);
  const ability =
    distance > env.maxDraws
      ? 0
      : hit(mass(effective), env.pool, env.draws) * model.stageDiscount ** distance * gate;
  return { name, shanten: distance, effective, gate, reward, ability, value: ability * reward };
}

export function projectOrdinaryDraw(o: AiObservation, index: number, discarded?: OrdinaryHandTile) {
  const draw = FOUR_COPY_INDEXES.map((c) => tileForFace(faces[index]!, c)).find(
    (t) =>
      t.id !== discarded?.id &&
      !o.hand.some((h) => h.id === t.id) &&
      !o.allMelds.some((m) => m.tiles.some((h) => h.id === t.id)),
  )!;
  const hand = [...o.hand, draw];
  const knownCounts = o.knownCounts.slice();
  knownCounts[index]!++;
  return {
    ...o,
    hand,
    legalDiscards: hand,
    knownCounts,
    passHu: false,
    wallCount: Math.max(0, o.wallCount - 1),
  };
}

function lookAhead(
  o: AiObservation,
  effective: ReturnType<typeof liveFaces>,
  env: Environment,
  mouth: ThreeMouthPlayerState,
  discarded?: OrdinaryHandTile,
) {
  const branches = effective.map(({ index, unknown }) => {
    const next = projectOrdinaryDraw(o, index, discarded);
    const { hand } = next;
    const best = evaluateDiscards(next)[0]!;
    const standing = { ...next, hand: hand.filter((t) => t.id !== best.tileId) };
    const draws = Math.max(0, env.draws - 1);
    const nextEnv = {
      ...env,
      draws,
      pool: Math.max(0, env.pool - 1),
      maxDraws: Math.max(0, env.maxDraws - 1),
      opponentDraws: Math.max(0, env.opponentDraws - env.offset),
      flowerChance: flowerChance(o.flowers.length, env.remainingFlowers, next.wallCount, draws),
    };
    const shape = createHandEvaluator(o.melds)(countFaces(standing.hand));
    const waits = shape.shanten === 0 ? waitValue(standing, shape.improving, nextEnv, mouth) : null;
    const route = shape.sevenPairs < shape.standard ? 'seven-pairs' : 'standard';
    const value =
      waits?.value ?? routeEstimate(standing, nextEnv, route, shape.shanten, shape.improving).value;
    return {
      index,
      unknown,
      discard: best.tileId,
      shanten: shape.shanten,
      effective: best.effectiveTileCount,
      legalUnknown: best.legalUnknown,
      legalWaits: best.legalWaits,
      discardWaits: best.discardWaits,
      value,
    };
  });
  const weight = mass(branches);
  return {
    branches,
    value: weight ? branches.reduce((s, b) => s + b.unknown * b.value, 0) / weight : 0,
  };
}

function specialChances(o: AiObservation, env: Environment, mouth: ThreeMouthPlayerState) {
  const pure = threePure(o.melds);
  const category = o.melds[0] && faceGroup(o.melds[0].tiles[0]!);
  const sameCategory = o.melds.every((m) => faceGroup(m.tiles[0]!) === category);
  const counts = countFaces(o.hand);
  const trigger = (onlyGroup?: string) => {
    // Already-held pairs can be offered directly; a singleton first needs another matching draw.
    let possible = 0;
    for (const [i, n] of counts.entries()) {
      const unknown = 4 - o.knownCounts[i]!;
      if (!n || (onlyGroup && faceGroup(tileForFace(faces[i]!, 1)) !== onlyGroup)) continue;
      possible += n >= 2 ? unknown : Math.max(0, unknown - 1) * hit(unknown, env.pool, env.draws);
    }
    return hit(possible * model.discardOffer, env.pool, env.opponentDraws);
  };
  const mouths = mouth.status === 'active' ? 3 : mouth.status === 'tracking' ? mouth.mouthCount : 0;
  const externalMouth =
    mouths && o.melds.length < 4 ? trigger() * model.futureClaim ** (3 - mouths) : 0;
  const concealedKongMass = counts.reduce(
    (s, n, i) => s + (n === 3 ? 4 - o.knownCounts[i]! : 0),
    0,
  );
  const selfMouth =
    mouth.status === 'active' && o.melds.length < 4
      ? (1 - externalMouth) * hit(concealedKongMass, env.pool, env.draws)
      : 0;
  const mouthChance = externalMouth + selfMouth;
  const pureChance =
    sameCategory && category && o.melds.length <= 3
      ? trigger(category) * model.futureClaim ** (3 - o.melds.length)
      : 0;
  const noFlower: HuPattern[] = o.flowers.length === 0 ? ['no-flower'] : [];
  // A special fourth claim replaces a natural finish. Simultaneous triggers prefer three-mouth.
  const mouthReward =
    (packagePoints(o, ['global-single-wait', ...noFlower]) +
      2 * packagePoints(o, ['all-pungs', ...noFlower])) /
    3;
  const pureReward = packagePoints(o, ['global-single-wait', 'pure-one-suit', ...noFlower]);
  const usablePure = mouth.status === 'active' ? 0 : Math.max(0, pureChance - mouthChance);
  const upgrades = o.melds
    .filter((m) => m.type === 'peng')
    .map((m) => ({
      face: faceIndex(m.tiles[0]!),
      drawChance: hit(4 - o.knownCounts[faceIndex(m.tiles[0]!)]!, env.pool, env.draws),
      restoresMenQing: o.melds.filter((m) => m.type === 'peng').length === 1,
      realizedValue: 0,
    }));
  return {
    mouth,
    pure,
    mouthChance,
    selfMouth,
    pureChance,
    upgrades,
    chance: mouthChance + usablePure,
    value:
      externalMouth * mouthReward +
      selfMouth * packagePoints(o, ['global-single-wait', ...noFlower]) +
      usablePure * pureReward,
  };
}

function evaluateStanding(o: AiObservation, offset: number, discard?: OrdinaryHandTile) {
  const env = environment(o, offset);
  const mouth = publicMouth(o);
  const shape = createHandEvaluator(o.melds)(countFaces(o.hand));
  const effective = liveFaces(o, shape.improving);
  const rack = o.melds.length === 4 ? discard : undefined;
  const waits = waitValue(o, shape.shanten === 0 ? shape.improving : 0, env, mouth, rack);
  const second = lookAhead(
    o,
    shape.shanten > 0 && env.draws > 0 ? effective : [],
    env,
    mouth,
    discard,
  );
  const routes = targetRoutes(o).map((r) => routeEstimate(o, env, r.name, r.shanten, r.improving));
  // Natural ready faces already include legal stacks and exact transfer amounts.
  // A route at zero distance must use its real waits, including dead waits.
  const std = routeEstimate(o, env, 'standard', shape.standard, shape.standardImproving);
  routes.push(std);
  if (Number.isFinite(shape.sevenPairs)) {
    const odd = countFaces(o.hand).reduce((bits, n, i) => bits | ((n % 2) << i), 0);
    routes.push(routeEstimate(o, env, 'seven-pairs', shape.sevenPairs, odd));
  }
  for (const route of routes) {
    if (route.shanten === 0)
      Object.assign(
        route,
        readyEstimate(
          waits.outcomes.filter((r) =>
            route.name === 'standard'
              ? r.standard
              : route.name === 'seven-pairs'
                ? !r.standard
                : r.patterns.includes(route.name),
          ),
          env,
        ),
      );
  }
  const forwardValue = hit(mass(effective), env.pool, env.draws) * second.value;
  const alternatives = routes.filter(
    (r) =>
      r.shanten > 0 &&
      (r.shanten !== shape.shanten || (r.name !== 'standard' && r.name !== 'seven-pairs')),
  );
  const natural = Math.max(waits.value, forwardValue, ...alternatives.map((r) => r.value));
  const special = specialChances(o, env, mouth);
  const value = (1 - special.chance) * natural + special.value;
  return {
    ...env,
    shanten: shape.shanten,
    standard: shape.standard,
    sevenPairs: Number.isFinite(shape.sevenPairs) ? shape.sevenPairs : null,
    effective,
    effectiveTileCount: mass(effective),
    ...waits,
    second,
    forwardValue,
    routes,
    special,
    rack: rack?.id,
    discard: discard?.id,
    natural,
    value,
  };
}

export function analyzePeng(o: PengObservation) {
  if (
    ![o.source, o.playerIndex].every((s) => Number.isInteger(s) && s >= 0 && s < 4) ||
    o.source === o.playerIndex
  )
    throw Error('Invalid claim seats');
  let skippedOpponents = 0;
  for (let s = nextPlayerIndex(o.source); s !== o.playerIndex; s = nextPlayerIndex(s))
    skippedOpponents++;
  const selected = o.hand
    .filter((t) => faceIndex(t) === faceIndex(o.tile))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 2);
  if (selected.length !== 2 || o.diHuDeclaration) throw Error('Invalid peng opportunity');
  const pass = evaluateStanding(o, skippedOpponents);
  const turnBenefit = pass.value * (1 - model.opponentSurvival ** skippedOpponents);
  pass.value -= turnBenefit;
  const meld: Meld = {
    id: 'candidate-peng',
    type: 'peng',
    tiles: [...selected, o.tile],
    fromPlayerIndex: o.source,
    claimedTileId: o.tile.id,
  };
  const hand = o.hand.filter((t) => !selected.includes(t));
  const after = {
    ...o,
    hand,
    melds: [...o.melds, meld],
    allMelds: [...o.allMelds, meld],
    passHu: false,
  };
  const pure = threePure(o.melds);
  const terminal = pure !== null && o.melds.length === 3 && pure === faceGroup(o.tile);
  const candidates = terminal
    ? []
    : hand.flatMap((t, i) =>
        hand.findIndex((h) => faceIndex(h) === faceIndex(t)) === i
          ? [evaluateStanding({ ...after, hand: hand.filter((h) => h !== t) }, 3, t)]
          : [],
      );
  candidates.sort((a, b) => b.value - a.value);
  const peng = candidates[0];
  const terminalPatterns: HuPattern[] = ['pure-one-suit', 'global-single-wait'];
  if (!o.flowers.length) terminalPatterns.push('no-flower');
  const pengValue = terminal ? packagePoints(after, terminalPatterns) : peng!.value;
  const chosen = pengValue > pass.value + model.tieMargin ? ('peng' as const) : ('pass' as const);
  const differences = peng && {
    natural: peng.natural - pass.natural,
    special:
      peng.special.value -
      peng.special.chance * peng.natural -
      (pass.special.value - pass.special.chance * pass.natural),
    turn: turnBenefit,
  };
  const drivers = differences
    ? [
        { metric: '合法成牌路线与听口收益', delta: differences.natural },
        { metric: '三嘴或三清的后续触发机会', delta: differences.special },
        { metric: '跳过对手的行牌机会', delta: differences.turn },
      ].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    : [];
  const reason = terminal
    ? '第四组同类碰触发三清结算'
    : Math.abs(pengValue - pass.value) <= model.tieMargin
      ? '两方案估值接近，保留自然摸牌'
      : drivers[0]!.metric + (drivers[0]!.delta > 0 ? '更有利于碰牌' : '更有利于过牌');
  return {
    strategy: 'AI_V1_1',
    chosen,
    reason,
    hardFlowers: o.flowers.length,
    visibleFlowers: o.visibleFlowers,
    tile: o.tile.id,
    source: o.source,
    skippedOpponents,
    pass,
    peng,
    candidates,
    pengValue,
    terminal,
    differences,
    drivers,
    plannedDiscard: chosen === 'peng' ? peng?.discard : undefined,
  };
}
export const pengStrategy: DiscardStrategy = {
  name: 'AI_V1_1',
  version: '1.1',
  choose: chooseDiscard,
  analyze: evaluateDiscards,
  peng: analyzePeng,
};
