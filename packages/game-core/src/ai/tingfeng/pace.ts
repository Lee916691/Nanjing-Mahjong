import { threePure } from '../../packages.js';
import { naturalWaits, standingShape } from '../discard.js';
import type { AiObservation, PengObservation } from '../observation.js';
import { projectOrdinaryDraw } from '../peng.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';
import { createTingfengTurns } from '../tingfeng.js';
import { expectationStrategy } from '../tingfeng-expectation.js';
import type { DiscardStrategy } from '../strategy.js';
import {
  afterPeng,
  checkClaim,
  chooseRoute,
  compatible,
  createRouteTurns,
  distance,
  mayPeng,
  routeStrategy,
  without,
  type Route,
} from './routes.js';

interface Branch {
  index: number;
  copies: number;
  draw: number | null;
  peng: number | null;
}

// The first advancing event costs U / E turns. A call is optional. Sorting by
// continuation time gives the best prefix without enumerating every subset.
export function estimatePace(pool: number, branches: readonly Branch[]) {
  let weight = 0,
    cost = pool;
  for (const b of branches) {
    if (b.draw === null) continue;
    weight += b.copies;
    cost += b.copies * b.draw;
  }
  const calls = branches.filter((b) => b.peng !== null).sort((a, b) => a.peng! - b.peng!);
  const accepted = new Set<number>();
  for (const b of calls) {
    if (b.peng! * weight >= cost) break;
    accepted.add(b.index);
    weight += 3 * b.copies;
    cost += 3 * b.copies * b.peng!;
  }
  return {
    weightedOuts: weight,
    before: weight ? pool / weight : null,
    total: weight ? cost / weight : null,
    branches: branches.map((b) => ({ ...b, call: accepted.has(b.index) })),
  };
}

type Shape = { shanten: number; improving: number };
type Pace = ReturnType<typeof estimatePace> & { hasPeng: boolean; goal: number };
function poolSize(o: AiObservation) {
  return o.knownCounts.reduce((n, k) => n + 4 - k, 0);
}

// A goal of zero includes the wait after tenpai. For more distant hands
// compare two advances, using exactly the same end point for pass and peng.
function forecast(
  route: Route,
  goal: number,
  reuseProfiles: boolean,
  selectRoute: typeof chooseRoute,
) {
  const evaluators = new Map<AiObservation['melds'], ReturnType<typeof createHandEvaluator>>();
  function shapeOf(o: AiObservation, counts: number[]) {
    let evaluate = evaluators.get(o.melds);
    if (!evaluate) {
      evaluate = createHandEvaluator(o.melds, reuseProfiles);
      evaluators.set(o.melds, evaluate);
    }
    return evaluate(counts);
  }

  function width(o: AiObservation, mask: number) {
    if (o.flowers.length < 4 && o.melds.some((m) => m.type === 'peng'))
      return naturalWaits(o, o.hand, mask).legalUnknown;
    let w = 0;
    for (; mask; mask &= mask - 1) w += 4 - o.knownCounts[31 - Math.clz32(mask & -mask)]!;
    return w;
  }

  function visit(o: AiObservation, target: Shape): Pace {
    const pool = poolSize(o);
    const counts = countFaces(o.hand);
    const mayCall = mayPeng(o, route);
    const current = mayCall ? selectRoute(o) : route;
    const branches: Branch[] = [];
    let hasPeng = false;

    function continuation(turn: AiObservation, claimed: boolean) {
      // At the two-advance horizon only feasibility matters. An ordinary
      // draw in the improvement mask already has an advancing discard.
      if (goal > 0 && target.shanten === goal + 1) {
        if (!claimed || distance(turn, route).shanten <= goal) return 0;
        return null;
      }
      let best = Infinity;
      const tiles = countFaces(turn.hand);
      let seen = 0;
      for (const cut of turn.hand) {
        const i = faceIndex(cut);
        if (seen & (1 << i)) continue;
        seen |= 1 << i;
        tiles[i]!--;
        const structural = shapeOf(turn, tiles);
        tiles[i]!++;
        const child = without(turn, cut.id);
        const next = route.kind === 'ordinary' ? structural : distance(child, route);
        if (next.shanten >= target.shanten) continue;
        if (structural.shanten === 0) {
          const live = width(child, structural.improving);
          if (live) {
            best = Math.min(best, goal ? 0 : (pool - 1) / (4 * live));
            continue;
          }
        }
        if (next.shanten === 0) continue;
        const remaining = visit(child, next);
        if (remaining.hasPeng) hasPeng = true;
        if (remaining.total !== null) best = Math.min(best, remaining.total);
      }
      return Number.isFinite(best) ? best : null;
    }

    for (let mask = target.improving; mask; mask &= mask - 1) {
      const index = 31 - Math.clz32(mask & -mask);
      const copies = 4 - o.knownCounts[index]!;
      if (!copies) continue;
      const turn = projectOrdinaryDraw(o, index);
      const tile = turn.hand.at(-1)!;
      const draw = continuation(turn, false);
      let peng: number | null = null;
      if (
        counts[index] === 2 &&
        mayCall &&
        mayPeng(o, current) &&
        compatible(route, tile) &&
        compatible(current, tile)
      ) {
        const offer = {
          ...o,
          tile,
          source: (o.playerIndex + 1) % 4,
          knownCounts: turn.knownCounts,
        };
        // After an actual discard the policy may have switched targets.
        const same = current.kind === route.kind && current.suit === route.suit;
        if (same || checkClaim(offer, current, distance(o, current).shanten)) {
          const pure = threePure(o.melds);
          peng =
            pure !== null && pure === (tile.category === 'wind' ? 'wind' : tile.suit)
              ? 0
              : continuation(afterPeng(offer), true);
          if (peng !== null) hasPeng = true;
        }
      }
      branches.push({ index, copies, draw, peng });
    }
    return { ...estimatePace(pool, branches), hasPeng, goal };
  }
  return visit;
}

function analyze(o: AiObservation, reuseProfiles = true, selectRoute = chooseRoute) {
  const rows = routeStrategy.analyze(o, reuseProfiles, selectRoute(o), selectRoute);
  const first = rows[0];
  const minimum = first?.targetShanten ?? 0;
  const search =
    first &&
    !first.legalUnknown &&
    minimum > 0 &&
    Number.isFinite(minimum) &&
    (minimum === 1 || mayPeng(o, first.route))
      ? forecast(first.route, Math.max(0, minimum - 2), reuseProfiles, selectRoute)
      : null;
  const rated = rows.map((row) => {
    let pace: Pace | null = null;
    if (search && row.targetShanten === minimum) {
      const standing = without(o, row.tileId);
      pace = search(standing, distance(standing, row.route));
    }
    const { expectation, lookahead, outs, weightedOuts, ...details } = row;
    return { ...details, pace, baseline: { expectation, lookahead, outs, weightedOuts } };
  });
  const active = rated.some((r) => r.pace?.hasPeng);
  return rated
    .map((r) => {
      const time = active ? r.pace?.total : null;
      return { ...r, priorities: [Number(time != null), -(time ?? 0), ...r.priorities] };
    })
    .sort((a, b) => b.priorities[0]! - a.priorities[0]! || b.priorities[1]! - a.priorities[1]!);
}

export function pacePeng(o: PengObservation, selectRoute = chooseRoute) {
  const knownCounts = o.knownCounts.slice();
  knownCounts[faceIndex(o.tile)]!--;
  const prior = { ...o, knownCounts };
  const route = selectRoute(prior);
  const before = distance(prior, route).shanten;
  const result = standingShape(o).legalUnknown ? undefined : checkClaim(o, route, before);
  const pass = { chosen: 'pass' as const, route, before, plannedDiscard: undefined };
  if (!result) return { ...pass, reason: '保听或没有符合目标的进向碰' };
  if (result.terminal) return { ...pass, chosen: 'peng' as const, reason: '三清直接结算' };
  const goal = Math.max(0, before - 2);
  const search = forecast(route, goal, true, selectRoute);
  const remaining = distance(o, route);
  const passTurns = Number.isFinite(remaining.shanten) ? search(o, remaining).total : null;
  let best = Infinity,
    plannedDiscard: typeof o.tile.id | undefined;
  for (const [id, shanten] of result.choices) {
    const child = without(result.after, id);
    const live = standingShape(child).legalUnknown;
    const turns = live
      ? goal
        ? 0
        : poolSize(child) / (4 * live)
      : shanten <= goal
        ? null
        : search(child, distance(child, route)).total;
    if (turns !== null && turns < best) {
      best = turns;
      plannedDiscard = result.after.hand.find((t) => t.id === id)!.id;
    }
  }
  const faster = plannedDiscard !== undefined && best < (passTurns ?? Infinity);
  return {
    route,
    before,
    passTurns,
    pengTurns: Number.isFinite(best) ? best : null,
    chosen: faster ? ('peng' as const) : ('pass' as const),
    plannedDiscard: faster ? plannedDiscard : undefined,
    reason: faster ? '碰后进向且预计更快' : '过牌预计不慢或碰后无有效进张',
  };
}

export const paceStrategy = {
  name: 'TINGFENG_V1_4_1',
  version: 'tingfeng-1.4.1',
  priorityLabels: ['存在可达的速度估计', '预计推进巡数更少', ...routeStrategy.priorityLabels],
  analyze,
  peng: pacePeng,
  choose(o: AiObservation) {
    const first = analyze(o)[0];
    if (!first) throw Error('No legal discard');
    return first.tileId;
  },
} satisfies DiscardStrategy;
export const paceTurns = createRouteTurns(paceStrategy);

// The plain experiment uses the same route in every hypothetical branch, not
// just at the root. Natural wins (including seven pairs) still use the referee.
const ordinary = (): Route => ({ kind: 'ordinary' });
export function plainPace(o: AiObservation, reuseProfiles = true) {
  return analyze(o, reuseProfiles, ordinary);
}
function analyzePlain(o: AiObservation, reuseProfiles = true) {
  if (o.flowers.length >= 4) return plainPace(o, reuseProfiles);
  // Align the diagnostic tie-breaks with the five unused pace/route labels.
  return expectationStrategy
    .analyze(o, reuseProfiles)
    .map((row) => ({ ...row, priorities: [0, 0, 0, 0, 0, ...row.priorities] }));
}
export const plainStrategy = {
  ...paceStrategy,
  name: 'TINGFENG_PLAIN',
  version: 'tingfeng-plain',
  analyze: analyzePlain,
  choose(o: AiObservation) {
    const best = analyzePlain(o)[0];
    if (!best) throw Error('No legal discard');
    return best.tileId;
  },
  peng: (o: PengObservation) => pacePeng(o, ordinary),
} satisfies DiscardStrategy;
export const plainTurns = createTingfengTurns(plainStrategy);
