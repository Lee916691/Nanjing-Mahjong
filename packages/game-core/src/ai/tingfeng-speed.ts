import { evaluateDiscards } from './discard.js';
import type { AiObservation } from './observation.js';
import { projectOrdinaryDraw } from './peng.js';
import { countFaces, createHandEvaluator } from './shanten.js';
import type { DiscardStrategy } from './strategy.js';
import { createTingfengTurns, tingfengStrategy } from './tingfeng.js';

type Row = ReturnType<typeof evaluateDiscards>[number];
export interface Branch {
  draw: number;
  copies: number;
  width: number;
}

// Probability of completing both steps, with no second step on the first hit's turn.
export function twoStepSpeed(first: number, second: number, turns: number) {
  let waiting = 1,
    advanced = 0,
    finished = 0;
  for (let i = 0; i < turns; i++) {
    finished += advanced * second;
    advanced = advanced * (1 - second) + waiting * first;
    waiting *= 1 - first;
  }
  return finished;
}

export function lookAhead(o: AiObservation, row: Row, turns: number, reuseProfiles: boolean) {
  const cut = o.hand.find((t) => t.id === row.tileId)!;
  const standing = { ...o, hand: o.hand.filter((t) => t.id !== row.tileId) };
  const counts = countFaces(standing.hand);
  const stock = o.knownCounts.map((n) => 4 - n);
  const pool = stock.reduce((a, b) => a + b, 0);
  const evaluate = createHandEvaluator(o.melds, reuseProfiles);
  const gated = o.flowers.length < 4 && o.melds.some((m) => m.type === 'peng');
  const ready = row.shanten === 0;
  const direct = new Set(
    (ready ? [...row.legalWaits, ...row.discardWaits] : row.effectiveFaces).map((f) => f.index),
  );
  const current = ready ? row.legalUnknown : row.effectiveTileCount;

  function widest(draw: number, target: number) {
    // In a closed hand every structural win qualifies, including at zero flowers.
    if (target === 0 && gated) {
      const next = projectOrdinaryDraw(standing, draw, cut);
      return evaluateDiscards(next, reuseProfiles).reduce((n, r) => Math.max(n, r.legalUnknown), 0);
    }
    let best = 0;
    counts[draw]!++;
    stock[draw]!--;
    for (let discard = 0; discard < counts.length; discard++) {
      if (!counts[discard]) continue;
      counts[discard]!--;
      const shape = evaluate(counts);
      counts[discard]!++;
      if (shape.shanten !== target) continue;
      let width = 0;
      for (let mask = shape.improving; mask; mask &= mask - 1) {
        width += stock[31 - Math.clz32(mask & -mask)]!;
      }
      best = Math.max(best, width);
    }
    stock[draw]!++;
    counts[draw]!--;
    return best;
  }

  const advances: Branch[] = [];
  const improvements: Branch[] = [];
  let nextTotal = 0,
    gainTotal = 0;
  for (const [draw, copies] of stock.entries()) {
    if (!copies) continue;
    if (direct.has(draw)) {
      if (ready) continue;
      const width = widest(draw, row.shanten - 1);
      advances.push({ draw, copies, width });
      nextTotal += copies * width;
    } else {
      // A non-advancing draw leaves the original live outs intact if discarded.
      const width = widest(draw, row.shanten);
      if (width <= current) continue;
      improvements.push({ draw, copies, width });
      gainTotal += copies * (width - current);
    }
  }
  const nextWidth = current ? nextTotal / current : 0;
  const meanGain = pool ? gainTotal / pool : 0;
  const speed = pool > 1 ? twoStepSpeed(current / pool, nextWidth / (pool - 1), turns) : 0;
  return { turns, speed, nextWidth, meanGain, advances, improvements };
}

export function remainingDraws(o: AiObservation) {
  const ordinary = Math.max(0, o.wallCount - (20 - o.visibleFlowers));
  return Math.min(10, Math.floor(ordinary / 4));
}

function analyze(o: AiObservation, reuseProfiles = true) {
  const rows = tingfengStrategy.analyze(o, reuseProfiles);
  const turns = remainingDraws(o);
  // Stable sort retains V1.0 legal entity order when every comparison ties.
  return rows
    .map((row) => {
      const lookahead =
        turns >= 2 && row.shanten === rows[0]!.shanten
          ? lookAhead(o, row, turns, reuseProfiles)
          : null;
      const priorities = [
        -row.shanten,
        lookahead?.speed ?? 0,
        row.priorities[1]!,
        lookahead?.nextWidth ?? 0,
        lookahead?.meanGain ?? 0,
        row.priorities[2]!,
      ];
      return { ...row, lookahead, priorities };
    })
    .sort((a, b) => {
      for (const [i, value] of a.priorities.entries()) {
        const difference = b.priorities[i]! - value;
        if (difference) return difference;
      }
      return 0;
    });
}

export const speedStrategy = {
  ...tingfengStrategy,
  name: 'TINGFENG_V1_1',
  version: 'tingfeng-1.1',
  priorityLabels: [
    '综合向听更低',
    '两步推进更快',
    '有效进张张数更多',
    '下一步平均进张更多',
    '同向听改良更多',
    '有效进张种数更多',
  ],
  analyze,
  choose(o: AiObservation) {
    const best = analyze(o)[0];
    if (!best) throw Error('No legal discard');
    return best.tileId;
  },
} satisfies DiscardStrategy;

export const speedTurns = createTingfengTurns(speedStrategy);
