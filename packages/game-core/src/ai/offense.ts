import { choose142 } from './offense-142.js';
import type { Arm142 } from './offense-142.js';
import { getRuleSet } from '../rules/index.js';
import type { GameState, WindTileKind } from '../state.js';
import { improvement } from './attack.js';
import { attackExclusions } from './attack-turns.js';
import { balancedTurns } from './balanced-defense.js';
import { evaluateDiscards, naturalWaits } from './discard.js';
import { createAiObservation } from './observation.js';
import type { AiObservation } from './observation.js';
import { routeCandidates, withinLookaheadBudget } from './offense-143.js';
import { massEvaluator } from './offense-mass.js';
import { projectOrdinaryDraw } from './peng.js';
import { countFaces, faceIndex } from './shanten.js';

type Arm = 'A' | 'B' | 'C' | 'D1' | 'D';
type Candidate = ReturnType<typeof evaluateDiscards>[number];
function readyValue(o: AiObservation, c: Candidate, p: number) {
  let rate = 0,
    income = 0;
  const common = { winnerPlayerIndex: o.playerIndex, playerCount: 4 };
  const rules = getRuleSet('nanjing-open');
  naturalWaits(
    o,
    o.hand.filter((t) => t.id !== c.tileId),
    c.structuralWaits.reduce((m, i) => m | (1 << i), 0),
    false,
    (i, self, ron) => {
      const n = 4 - o.knownCounts[i]!;
      if (!n) return;
      if (self) {
        rate += n;
        income +=
          n *
          rules
            .getHuScoreTransfers({
              ...common,
              source: 'self-draw',
              drawSource: 'wall-head',
              evaluation: self,
            })
            .reduce((sum, t) => sum + t.amount, 0);
      }
      if (ron) {
        const edge = Math.min(i % 9, 8 - (i % 9));
        const offer = 3 * (i >= 27 ? 1.55 : [1.45, 1.1, 0.85, 0.72, 0.72][edge]!);
        rate += n * offer;
        income +=
          n *
          offer *
          rules.getHuScoreTransfers({
            ...common,
            source: 'discard',
            payerPlayerIndex: (o.playerIndex + 1) % 4,
            evaluation: ron,
          })[0]!.amount;
      }
    },
  );
  return rate ? (-Math.expm1(-rate * p) * income) / rate : 0;
}
function drawShare(o: AiObservation) {
  const pool = o.knownCounts.reduce((s, n) => s + 4 - n, 0);
  return (
    Math.min(8, Math.max(0.25, (o.wallCount - (20 - o.visibleFlowers)) / 5)) / Math.max(1, pool)
  );
}
function oneAwayChoice(
  o: AiObservation,
  winds: readonly WindTileKind[],
  rows: Candidate[],
  a: Candidate,
  scores?: Map<Candidate, number>,
  expansion?: { baseline: Candidate; added: Candidate[] },
) {
  if (
    a.shanten !== 1 ||
    !a.effectiveTileCount ||
    o.wallCount - (20 - o.visibleFlowers) < 8 ||
    (winds.length >= 2 && o.hand.find((t) => t.id === a.tileId)!.category === 'wind')
  )
    return a;
  const options = rows.filter((c) => c.effectiveTileCount >= a.effectiveTileCount);
  if (!withinLookaheadBudget(options)) return a;
  if (expansion) {
    const extra = routeCandidates(o, rows, a.effectiveTileCount);
    if (withinLookaheadBudget(extra)) expansion.added = extra;
  }
  if (options.length < 2 && !expansion?.added.length) return a;
  const value = (c: Candidate) => {
    const discarded = o.hand.find((t) => t.id === c.tileId)!;
    const standing = { ...o, hand: o.hand.filter((t) => t.id !== discarded.id) };
    let sum = 0;
    for (const { index, unknown } of c.effectiveFaces) {
      const next = projectOrdinaryDraw(standing, index, discarded),
        p = drawShare(next);
      let highest = 0;
      for (const row of evaluateDiscards(next)) {
        if (row.legalUnknown) highest = Math.max(highest, readyValue(next, row, p));
      }
      sum += highest * unknown;
    }
    return sum;
  };
  const base = value(a);
  scores?.set(a, base);
  let chosen = a,
    high = base * 1.05;
  const consider = (c: Candidate) => {
    const score = value(c);
    scores?.set(c, score);
    if (score > high) {
      high = score;
      chosen = c;
    }
  };
  for (const c of options) if (c !== a) consider(c);
  if (expansion) {
    // Snapshot M before comparing the additional cuts at the same threshold.
    expansion.baseline = chosen;
    for (const c of expansion.added) consider(c);
  }
  return chosen;
}
function improvedChoice(
  o: AiObservation,
  winds: readonly WindTileKind[],
  c: Candidate,
  scores: Map<Candidate, number>,
) {
  const base = scores.get(c),
    early = c.shanten === 2 || c.shanten === 3;
  if (
    base === undefined ||
    (!early && base <= 0) ||
    !c.effectiveTileCount ||
    o.wallCount - (20 - o.visibleFlowers) < 32 ||
    (o.flowers.length < 4 && o.melds.some((m) => m.type === 'peng')) ||
    (winds.length >= 2 && o.hand.find((t) => t.id === c.tileId)!.category === 'wind')
  )
    return c;
  const near = [...scores].filter(
    ([row, v]) =>
      row.effectiveTileCount >= c.effectiveTileCount &&
      (early ? v >= base - 1 : v >= 0.95 * base && v <= 1.05 * base),
  );
  const live = o.knownCounts.filter((n) => n < 4).length;
  if (
    near.length < 2 ||
    near.length > 4 ||
    near.reduce((s, [row]) => s + live - row.effectiveFaceCount, 0) > 96
  )
    return c;
  const meanGain = (row: Candidate) =>
    improvement(
      { ...o, hand: o.hand.filter((t) => t.id !== row.tileId) },
      new Set(row.effectiveFaces.map((f) => f.index)),
    ).M;
  const m = meanGain(c),
    price = early ? 0.5 : (0.5 * base) / c.effectiveTileCount;
  let best = c,
    high = base + price * m;
  for (const [row, v] of near) {
    if (row === c) continue;
    const gain = meanGain(row),
      value = v + price * gain;
    if (gain > m && value > high + 1e-12) {
      best = row;
      high = value;
    }
  }
  return best;
}
function choices(
  o: AiObservation,
  winds: readonly WindTileKind[],
  arm: Arm,
  variant?: { arm: Arm142 | 'routes'; game: GameState; debug?: boolean },
) {
  const rows = evaluateDiscards(o),
    first = rows[0]!;
  const candidates = rows.filter(
    (c) => c.shanten === first.shanten && (!first.legalUnknown || c.legalUnknown),
  );
  if (candidates.length <= 1) return { chosen: first.tileId, baseChoice: first.tileId };
  const counts = countFaces(o.hand),
    p = drawShare(o);
  const mass =
    arm === 'B' &&
    !first.legalUnknown &&
    (o.flowers.length >= 4 || !o.melds.some((m) => m.type === 'peng'))
      ? massEvaluator(o.knownCounts, o.melds.length, p, o.flowers.length === 0 ? 1.75 : 2.5)
      : null;
  const scores = arm === 'D' || arm === 'D1' ? new Map<Candidate, number>() : undefined;
  let best = first,
    high = -Infinity;
  for (const c of candidates) {
    const t = o.hand.find((t) => t.id === c.tileId)!,
      i = faceIndex(t);
    const wind =
      t.category === 'wind' && !winds.includes(t.wind) ? ([0.5, 1.5, 4, 18][winds.length] ?? 0) : 0;
    let value;
    if (first.legalUnknown) value = readyValue(o, c, p);
    else if (mass) {
      counts[i]!--;
      value = mass(counts) * (1 + wind * 0.07);
      counts[i]!++;
    } else {
      // Connectivity of the discarded tile: live neighbors make isolated central tiles worth retaining.
      let neighbors = 0;
      if (i < 27)
        for (const d of [-2, -1, 1, 2]) {
          const k = i + d;
          if (k < 0 || Math.floor(k / 9) !== Math.floor(i / 9)) continue;
          neighbors +=
            (4 - o.knownCounts[k]!) * (Math.abs(d) === 1 ? 0.35 : 0.2) +
            Math.min(1, counts[k]!) * 0.7;
        }
      const pair = c.sevenPairs !== null && c.sevenPairs <= 2 ? (3 - c.sevenPairs) * 3.5 : 0;
      value = c.effectiveTileCount + 0.15 * c.effectiveFaceCount - neighbors + pair + wind;
    }
    if (arm === 'D' && (first.shanten === 2 || first.shanten === 3)) scores!.set(c, value);
    if (value > high + 1e-12) {
      high = value;
      best = c;
    }
  }
  const expansion =
    variant?.arm === 'routes' && best.shanten === 1
      ? { baseline: best, added: [] as Candidate[] }
      : undefined;
  const trace = expansion && variant?.debug ? new Map<Candidate, number>() : undefined;
  const c =
    arm === 'C' || scores
      ? oneAwayChoice(o, winds, candidates, best, scores ?? trace, expansion)
      : best;
  if (variant) {
    const chosen = choose142(
      variant.arm === 'routes' ? 'S' : variant.arm,
      variant.game,
      o,
      candidates,
      c,
    );
    return {
      chosen: chosen.tileId,
      baseChoice: variant.arm === 'routes' ? (expansion?.baseline ?? chosen).tileId : c.tileId,
      details:
        trace && expansion
          ? {
              initial: best.tileId,
              added: expansion.added.map((r) => r.tileId),
              scores: Object.fromEntries([...trace].map(([row, score]) => [row.tileId, score])),
            }
          : undefined,
    };
  }
  return {
    chosen: scores ? improvedChoice(o, winds, c, scores).tileId : c.tileId,
    baseChoice: scores ? c.tileId : best.tileId,
  };
}
export function offenseDiscard(o: AiObservation, winds: readonly WindTileKind[], arm: Arm) {
  return choices(o, winds, arm).chosen;
}
type Discard = typeof balancedTurns.discard;
interface Turns {
  reaction: typeof balancedTurns.reaction;
  discard(...args: Parameters<Discard>): Omit<ReturnType<Discard>, 'analysis'> & {
    analysis?: unknown;
    attack?: { baseline: string; report: { chosen: string; reason: string } };
  };
}
export const yuque142Version = '1.4.2';
export const yuque142Turns = () => offenseTurns('S');
export const yuque15Version = '1.5';
export const yuque15Turns = () => offenseTurns('routes');

export function offenseTurns(arm: Arm | Arm142 | 'routes'): Turns {
  const variant = arm === 'T' || arm === 'S' || arm === 'TS' || arm === 'routes';
  return {
    reaction: balancedTurns.reaction,
    discard(...args: Parameters<typeof balancedTurns.discard>) {
      const [g, , debug, plan] = args,
        old = balancedTurns.discard(...args),
        seat = g.currentPlayerIndex,
        routes =
          arm === 'routes' &&
          g.players.length === 4 &&
          g.ruleSetId === 'nanjing-open' &&
          !g.legacyThreeMouth;
      if (
        old.action.type !== 'DISCARD_TILE' ||
        old.fallback ||
        attackExclusions(g, !!plan).length ||
        g.players[seat]!.melds.length > (routes ? 3 : 2) ||
        g.gangPackage.status === 'active'
      )
        return old;
      const o = createAiObservation(g),
        { chosen, baseChoice, details } = choices(
          o,
          g.specialDiscardTracking.windSequences[seat]!.winds,
          variant ? 'C' : arm,
          variant ? { arm: arm === 'routes' && !routes ? 'S' : arm, game: g, debug } : undefined,
        ),
        baseline =
          variant || arm === 'C' || arm === 'D1' || arm === 'D' ? baseChoice : old.action.tileId;
      return {
        ...old,
        action: { type: 'DISCARD_TILE' as const, tileId: chosen },
        attack: { baseline, report: { chosen, reason: 'offense-' + arm } },
        analysis: debug ? { baseline, chosen, arm, ...details } : undefined,
      };
    },
  };
}
