import { tileForFace } from '../hu.js';
import type { Meld } from '../meld.js';
import { getRuleSet } from '../rules/index.js';
import {
  FOUR_COPY_INDEXES,
  NUMBER_TILE_SUITS,
  NUMBER_TILE_RANKS,
  WIND_TILE_KINDS,
} from '../state.js';
import type { HuEvaluation, HuPattern, OrdinaryHandTile, OrdinaryTileFace } from '../state.js';
import type { AiObservation } from './observation.js';
import { countFaces, createHandEvaluator, faceIndex } from './shanten.js';

export const faces: OrdinaryTileFace[] = [
  ...NUMBER_TILE_SUITS.flatMap((suit) =>
    NUMBER_TILE_RANKS.map((rank) => ({ category: 'number' as const, suit, rank })),
  ),
  ...WIND_TILE_KINDS.map((wind) => ({ category: 'wind' as const, wind })),
];
const flowerExemptions = new Set<HuPattern>([
  'men-qing',
  'all-pungs',
  'global-single-wait',
  'mixed-one-suit',
  'pure-one-suit',
  'seven-pairs',
  'dragon-seven-pairs',
]);
type Wait = { index: number; unknown: number; patterns: readonly HuPattern[] };

export function naturalWaits(
  o: AiObservation,
  concealedTiles: readonly OrdinaryHandTile[],
  mask: number,
  passHu = false,
  onWait?: (index: number, self: HuEvaluation | null, discard: HuEvaluation | false | null) => void,
) {
  const legalWaits: Wait[] = [],
    discardWaits: Wait[] = [],
    structuralWaits: number[] = [];
  let legalUnknown = 0;
  if (mask === 0) return { legalWaits, discardWaits, structuralWaits, legalUnknown };
  for (const [index, face] of faces.entries()) {
    if (!(mask & (1 << index))) continue;
    structuralWaits.push(index);
    const unknown = 4 - o.knownCounts[index]!;
    const visibleHand = unknown ? o.hand : concealedTiles;
    const visibleMelds = unknown ? o.allMelds : o.melds;
    const winningTile = FOUR_COPY_INDEXES.map((copy) => tileForFace(face, copy)).find(
      (t) =>
        !visibleHand.some((h) => h.id === t.id) &&
        !visibleMelds.some((m) => m.tiles.some((h) => h.id === t.id)),
    )!;
    const context = {
      winnerPlayerIndex: o.playerIndex,
      playerCount: 4,
      concealedTiles,
      melds: o.melds,
      flowers: o.flowers,
      allMelds: o.allMelds,
      winningTile,
      dealerIndex: o.dealerIndex,
      diHuDeclaration: o.diHuDeclaration,
    };
    const rules = getRuleSet('nanjing-open');
    const self = rules.evaluateHu({ ...context, source: 'self-draw', drawSource: 'wall-head' });
    const discard =
      !passHu &&
      rules.evaluateHu({
        ...context,
        source: 'discard',
        payerPlayerIndex: (o.playerIndex + 1) % 4,
      });
    onWait?.(index, self, discard);
    if (self) legalWaits.push({ index, unknown, patterns: self.patterns });
    if (discard) discardWaits.push({ index, unknown, patterns: discard.patterns });
    if (self || discard) legalUnknown += unknown;
  }
  return { legalWaits, discardWaits, structuralWaits, legalUnknown };
}

export function standingShape(o: AiObservation) {
  const { shanten, improving } = createHandEvaluator(o.melds)(countFaces(o.hand));
  const effectiveTileCount = o.knownCounts.reduce(
    (sum, known, i) => sum + (improving & (1 << i) ? 4 - known : 0),
    0,
  );
  const waits = naturalWaits(o, o.hand, shanten === 0 ? improving : 0, o.passHu);
  return { shanten, effectiveTileCount, ...waits };
}

function oneSuitSupport(counts: readonly number[], melds: readonly Meld[]) {
  const winds = counts.slice(27).reduce((a, b) => a + b, 0);
  let best = 0;
  for (let suit = 0; suit < 3; suit++) {
    if (
      melds.some((m) => {
        const group = Math.floor(faceIndex(m.tiles[0]!) / 9);
        return group !== 3 && group !== suit;
      })
    )
      continue;
    best = Math.max(best, winds + counts.slice(9 * suit, 9 * suit + 9).reduce((a, b) => a + b, 0));
  }
  return best;
}

export function evaluateDiscards(observation: AiObservation, reuseProfiles = true) {
  const evaluate = createHandEvaluator(observation.melds, reuseProfiles);
  const counts = countFaces(observation.hand);
  const ordinaryInWall = Math.max(0, observation.wallCount - (20 - observation.visibleFlowers));
  const unknownPool = ordinaryInWall + observation.opponentHandCount;
  const wallShare = unknownPool ? ordinaryInWall / unknownPool : 0;
  const seen = new Set<number>();
  const candidates = observation.legalDiscards.flatMap((tile) => {
    const face = faceIndex(tile);
    if (seen.has(face)) return [];
    seen.add(face);
    const remaining = counts.slice();
    remaining[face] = remaining[face]! - 1;
    const { standard, shanten, sevenPairs, improving } = evaluate(remaining);
    const effectiveFaces = observation.knownCounts.flatMap((known, index) => {
      const unknown = 4 - known;
      return unknown && improving & (1 << index)
        ? [{ index, unknown, estimatedInWall: unknown * wallShare }]
        : [];
    });
    const effectiveTileCount = effectiveFaces.reduce((sum, f) => sum + f.unknown, 0);
    const waits = naturalWaits(
      observation,
      observation.hand.filter((t) => t.id !== tile.id),
      shanten === 0 ? improving : 0,
    );
    const { legalWaits, legalUnknown } = waits;
    // Secondary shape preferences only. Legal patterns above come from the ruleset.
    const pungSupport = remaining.reduce((sum, n) => sum + (n >= 2 ? Math.min(n, 3) : 0), 0);
    const liveWaits = legalWaits.filter((wait) => wait.unknown > 0);
    const priorities = [
      -shanten,
      legalUnknown,
      effectiveTileCount,
      effectiveFaces.length,
      liveWaits.length,
      -sevenPairs,
      pungSupport,
      oneSuitSupport(remaining, observation.melds),
      Math.max(0, ...liveWaits.map((w) => w.patterns.length)),
    ];
    return [
      {
        tileId: tile.id,
        shanten,
        standard,
        sevenPairs: Number.isFinite(sevenPairs) ? sevenPairs : null,
        effectiveFaces,
        effectiveFaceCount: effectiveFaces.length,
        effectiveTileCount,
        estimatedEffectiveInWall: effectiveTileCount * wallShare,
        ...waits,
        hardFlowers: observation.flowers.length,
        exemptFaces: legalWaits
          .filter((w) => w.patterns.some((p) => flowerExemptions.has(p)))
          .map((w) => w.index),
        priorities,
      },
    ];
  });
  return candidates.sort((a, b) => {
    for (let i = 0; i < a.priorities.length; i++) {
      if (a.priorities[i] !== b.priorities[i]) return b.priorities[i]! - a.priorities[i]!;
    }
    return 0;
  });
}

export function chooseDiscard(observation: AiObservation): OrdinaryHandTile['id'] {
  if (observation.legalDiscards.length === 1) return observation.legalDiscards[0]!.id;
  const best = evaluateDiscards(observation)[0];
  if (!best) throw new Error('No legal discard');
  return best.tileId;
}
