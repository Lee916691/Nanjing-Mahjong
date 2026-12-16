import type { AiObservation } from './observation.js';
import { countFaces, createHandEvaluator, faceIndex } from './shanten.js';
import type { DiscardStrategy } from './strategy.js';
import { createTingfengTurns } from './tingfeng.js';
import { speedStrategy, twoStepSpeed } from './tingfeng-speed.js';

export function isolatedValue(index: number, counts: readonly number[], known: readonly number[]) {
  if (counts[index] !== 1) return null;
  let value = 4 - known[index]!;
  if (index >= 27) return value;
  const suit = index - (index % 9);
  for (let start = Math.max(suit, index - 2); start <= Math.min(index, suit + 6); start++) {
    for (let other = start; other <= start + 2; other++) {
      if (other === index) continue;
      if (counts[other]) return null;
      value += 4 - known[other]!;
    }
  }
  return value;
}

type Row = ReturnType<typeof speedStrategy.analyze>[number];

// Search only direct advances. Misses consume one opportunity at the current node.
// The returned curve is indexed by draws left, so the cut can depend on the
// current draw and remaining time, never on the identity of the following draw.
function createSearch(o: AiObservation, reuseProfiles: boolean) {
  const evaluate = createHandEvaluator(o.melds, reuseProfiles);
  const hand = countFaces(o.hand);
  const stock = o.knownCounts.map((n) => 4 - n);
  const pool = stock.reduce((sum, n) => sum + n, 0);

  function visit(depth: number, mask: number, unseen: number, turns: number): number[] {
    const curve = Array<number>(turns + 1).fill(0);
    if (!depth) {
      // A closed, undeclared hand has no four-flower gate.
      for (; mask; mask &= mask - 1) curve[0]! += stock[31 - Math.clz32(mask & -mask)]!;
      return curve;
    }
    if (unseen <= depth || turns <= depth) return curve;
    let outs = 0;
    for (; mask; mask &= mask - 1) {
      const draw = 31 - Math.clz32(mask & -mask);
      const copies = stock[draw]!;
      if (!copies) continue;
      outs += copies;
      hand[draw]!++;
      stock[draw]!--;
      const best = Array<number>(turns).fill(0);
      for (let cut = 0; cut < hand.length; cut++) {
        if (!hand[cut] || cut === draw) continue;
        hand[cut]!--;
        const shape = evaluate(hand);
        if (shape.shanten === depth - 1) {
          const child = visit(depth - 1, shape.improving, unseen - 1, turns - 1);
          for (let t = 0; t < turns; t++) best[t] = Math.max(best[t]!, child[t]!);
        }
        hand[cut]!++;
      }
      stock[draw]!++;
      hand[draw]!--;
      for (let t = 0; t < turns; t++) curve[t]! += copies * best[t]!;
    }
    if (depth === 1) {
      const next = outs ? curve[0]! / outs : 0;
      for (let t = 0; t <= turns; t++)
        curve[t] = twoStepSpeed(outs / unseen, next / (unseen - 1), t);
    } else {
      for (let t = turns; t > 0; t--) curve[t] = curve[t - 1]! / unseen;
      curve[0] = 0;
      for (let t = 1; t <= turns; t++) curve[t]! += (1 - outs / unseen) * curve[t - 1]!;
    }
    return curve;
  }

  return (row: Row, cut: number, turns: number) => {
    hand[cut]!--;
    const mask = row.effectiveFaces.reduce((bits, f) => bits | (1 << f.index), 0);
    const score = visit(2, mask, pool, turns)[turns]!;
    hand[cut]!++;
    return score;
  };
}

type SearchRow = Row & {
  searchScore: number | null;
  isolation: number | null;
  retreat: boolean;
};

function analyzeSearch(
  o: AiObservation,
  reuseProfiles: boolean,
  allowRetreat: boolean,
): SearchRow[] {
  const rows = speedStrategy.analyze(o, reuseProfiles);
  const first = rows[0];
  if (!first) return [];
  const turns = first.lookahead?.turns ?? 0;
  const closed = !o.diHuDeclaration && !o.melds.some((m) => m.type === 'peng');
  const retreat =
    allowRetreat &&
    closed &&
    turns >= 3 &&
    first.shanten === 1 &&
    first.effectiveTileCount < 9 &&
    !o.melds.length &&
    (o.ownDiscardCount ?? Infinity) < 9;
  const deep = closed && turns >= 3 && (first.shanten === 2 || retreat);
  const search = deep ? createSearch(o, reuseProfiles) : null;
  const counts = countFaces(o.hand);
  const candidates = rows.map((row) => {
    const cut = faceIndex(o.hand.find((tile) => tile.id === row.tileId)!);
    const eligible = row.shanten === first.shanten || (retreat && row.shanten === 2);
    const searchScore =
      !eligible || !search
        ? null
        : row.shanten === 2
          ? search(row, cut, turns)
          : row.lookahead!.speed;
    const isolation =
      eligible && closed && first.shanten > 0 && turns >= 2
        ? isolatedValue(cut, counts, o.knownCounts)
        : null;
    const priorities = [
      Number(eligible),
      searchScore ?? 0,
      ...row.priorities,
      Number(isolation !== null),
      -(isolation ?? 0),
    ];
    return {
      ...row,
      searchScore,
      isolation,
      retreat: eligible && row.shanten > first.shanten,
      priorities,
    };
  });
  return candidates.sort((a, b) => {
    for (const [i, value] of a.priorities.entries()) {
      const difference = b.priorities[i]! - value;
      if (difference) return difference;
    }
    return 0;
  });
}

function createSearchStrategy(name: string, version: string, allowRetreat: boolean) {
  const analyze = (o: AiObservation, reuseProfiles = true) =>
    analyzeSearch(o, reuseProfiles, allowRetreat);
  return {
    ...speedStrategy,
    name,
    version,
    priorityLabels: [
      '保留当前向听',
      '递归推进评分更高',
      ...speedStrategy.priorityLabels,
      '优先打孤张',
      '孤张连接价值更低',
    ],
    analyze,
    choose(o: AiObservation) {
      const best = analyze(o)[0];
      if (!best) throw Error('No legal discard');
      return best.tileId;
    },
  } satisfies DiscardStrategy;
}

export const searchStrategy = createSearchStrategy('TINGFENG_V1_2', 'tingfeng-1.2', true);
export const searchTurns = createTingfengTurns(searchStrategy);

export const noRetreatStrategy = createSearchStrategy('TINGFENG_V1_2_1', 'tingfeng-1.2.1', false);
export const noRetreatTurns = createTingfengTurns(noRetreatStrategy);
