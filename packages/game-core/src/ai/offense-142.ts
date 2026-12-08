import { getRuleSet } from '../rules/index.js';
import type { GameState, OrdinaryHandTile } from '../state.js';
import { type evaluateDiscards, naturalWaits } from './discard.js';
import type { AiObservation } from './observation.js';
import { countFaces, createHandEvaluator, faceIndex } from './shanten.js';

export type Arm142 = 'T' | 'S' | 'TS';
type Row = ReturnType<typeof evaluateDiscards>[number];

// Integer numerator for the expected number of advances in two draws without replacement.
// All candidates have denominator U*(U-1); a drawn face and an originally discarded face are not recycled.
export function twoDrawAdvances(o: AiObservation, discard: OrdinaryHandTile, row: Row) {
  const counts = countFaces(o.hand),
    stock = o.knownCounts.map((n) => 4 - n);
  counts[faceIndex(discard)]!--;
  const evaluate = createHandEvaluator(o.melds),
    pool = stock.reduce((a, b) => a + b, 0);
  let numerator = row.effectiveTileCount * (pool - 1);
  const direct = new Set(row.effectiveFaces.map((f) => f.index));
  for (const [draw, copies] of stock.entries()) {
    if (!copies) continue;
    stock[draw]!--;
    counts[draw]!++;
    const target = direct.has(draw) ? 1 : 2;
    let widest = 0;
    for (let cut = 0; cut < counts.length; cut++) {
      if (!counts[cut]) continue;
      counts[cut]!--;
      const shape = evaluate(counts);
      counts[cut]!++;
      if (shape.shanten !== target) continue;
      // improving is the union for the closest standard / seven-pairs routes, not their sum.
      let width = 0;
      for (let mask = shape.improving; mask; mask &= mask - 1)
        width += stock[31 - Math.clz32(mask & -mask)]!;
      widest = Math.max(widest, width);
    }
    numerator += copies * widest;
    counts[draw]!--;
    stock[draw]!++;
  }
  return numerator;
}

function waitReceipts(o: AiObservation, row: Row) {
  const signature: string[] = [];
  const common = { winnerPlayerIndex: o.playerIndex, playerCount: 4 },
    rules = getRuleSet('nanjing-open');
  // This player is about to discard; any existing pass-hu restriction ends on their own discard.
  naturalWaits(
    o,
    o.hand.filter((t) => t.id !== row.tileId),
    row.structuralWaits.reduce((m, i) => m | (1 << i), 0),
    false,
    (i, self, ron) => {
      if (!self && !ron) return;
      const selfIncome =
        self &&
        rules
          .getHuScoreTransfers({
            ...common,
            source: 'self-draw',
            drawSource: 'wall-head',
            evaluation: self,
          })
          .reduce((s, t) => s + t.amount, 0);
      const ronIncome =
        ron &&
        rules.getHuScoreTransfers({
          ...common,
          source: 'discard',
          payerPlayerIndex: (o.playerIndex + 1) % 4,
          evaluation: ron,
        })[0]!.amount;
      signature.push(`${i}/${4 - o.knownCounts[i]!}/${selfIncome ?? '-'}/${ronIncome || '-'}`);
    },
  );
  return signature.join(';');
}

export function choose142(
  arm: Arm142,
  g: GameState,
  o: AiObservation,
  rows: readonly Row[],
  c: Row,
) {
  if (g.diHuDeclarations?.declarations.length || g.players.length !== 4) return c;
  const tile = (r: Row) => o.hand.find((t) => t.id === r.tileId)!;
  const follow = g.specialDiscardTracking.followDiscard;
  const guarded = (t: OrdinaryHandTile) =>
    t.category === 'wind' ||
    g.players[o.playerIndex]!.discardPile.filter((r) => faceIndex(r.tile) === faceIndex(t))
      .length >= 3 ||
    (follow?.expectedPlayerIndex === o.playerIndex &&
      follow.followerCount === 2 &&
      faceIndex(t) === faceIndex(follow.tileFace));
  if (guarded(tile(c))) return c;
  if (
    arm !== 'S' &&
    c.shanten === 2 &&
    c.effectiveTileCount &&
    o.wallCount - (20 - o.visibleFlowers) >= 32 &&
    (o.flowers.length >= 4 || !o.melds.some((m) => m.type === 'peng'))
  ) {
    const near = rows.filter(
      (r) =>
        r.shanten === 2 &&
        r.effectiveTileCount > 0 &&
        r.effectiveTileCount >= c.effectiveTileCount - 1 &&
        !guarded(tile(r)),
    );
    if (near.length < 2) return c;
    let best = c,
      high = twoDrawAdvances(o, tile(c), c);
    for (const r of near)
      if (r !== c) {
        const score = twoDrawAdvances(o, tile(r), r);
        if (score > high) {
          best = r;
          high = score;
        }
      }
    return best;
  }
  if (
    arm === 'T' ||
    !c.legalUnknown ||
    g.selfDrawProvenance?.source !== 'wall-head' ||
    !follow ||
    follow.expectedPlayerIndex !== o.playerIndex
  )
    return c;
  const latest = g.players[(o.playerIndex + 3) % 4]!.discardPile.at(-1);
  if (!latest || latest.claimedByMeldId || faceIndex(latest.tile) !== faceIndex(follow.tileFace))
    return c;
  const next = rows.find((r) => faceIndex(tile(r)) === faceIndex(latest.tile));
  const drawn = o.hand.find((t) => t.id === g.selfDrawProvenance?.tileId);
  if (
    !drawn ||
    !rows.some((r) => r.legalUnknown && faceIndex(tile(r)) === faceIndex(drawn)) ||
    !next ||
    next === c ||
    next.legalUnknown !== c.legalUnknown ||
    guarded(tile(next))
  )
    return c;
  return waitReceipts(o, c) === waitReceipts(o, next) ? next : c;
}
