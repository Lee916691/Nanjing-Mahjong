import { getWinningTileFaces, tileForFace } from '../hu.js';
import type { Meld } from '../meld.js';
import { getRuleSet } from '../rules/index.js';
import { FOUR_COPY_INDEXES } from '../state.js';
import type { HuPattern, OrdinaryHandTile } from '../state.js';
import type { AiObservation } from './observation.js';
import { countFaces, createHandEvaluator, faceIndex } from './shanten.js';

function legalWaitsAfterDiscard(observation: AiObservation, concealedTiles: OrdinaryHandTile[]) {
  const { melds, allMelds, flowers, playerIndex, dealerIndex, diHuDeclaration } = observation;
  const ownedAfterDiscard = new Set(
    [...concealedTiles, ...melds.flatMap((m) => m.tiles)].map((tile) => tile.id),
  );
  const inHandOrMeld = new Set(
    [...observation.hand, ...allMelds.flatMap((m) => m.tiles)].map((t) => t.id),
  );
  const waits: { index: number; unknown: number; patterns: readonly HuPattern[] }[] = [];
  for (const face of getWinningTileFaces({ concealedTiles, melds }) ?? []) {
    const index = faceIndex(face);
    const unknown = 4 - observation.knownCounts[index]!;
    // For a dead wait, the rules query still needs a hypothetical fourth tile.
    const used = unknown > 0 ? inHandOrMeld : ownedAfterDiscard;
    const winningTile = FOUR_COPY_INDEXES.map((copy) => tileForFace(face, copy)).find(
      (tile) => !used.has(tile.id),
    )!;
    const hu = getRuleSet('nanjing-open').evaluateHu({
      source: 'self-draw',
      drawSource: 'wall-head',
      winnerPlayerIndex: playerIndex,
      playerCount: 4,
      concealedTiles,
      melds,
      flowers,
      allMelds,
      winningTile,
      dealerIndex,
      diHuDeclaration,
    });
    if (hu) waits.push({ index, unknown, patterns: hu.patterns });
  }
  return waits;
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

export function evaluateDiscards(observation: AiObservation) {
  const evaluate = createHandEvaluator(observation.melds);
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
    const { shanten, sevenPairs, improving } = evaluate(remaining);
    const effectiveFaces = observation.knownCounts.flatMap((known, index) => {
      const unknown = 4 - known;
      return unknown && improving & (1 << index)
        ? [{ index, unknown, estimatedInWall: unknown * wallShare }]
        : [];
    });
    const effectiveTileCount = effectiveFaces.reduce((sum, f) => sum + f.unknown, 0);
    const legalWaits =
      shanten === 0
        ? legalWaitsAfterDiscard(
            observation,
            observation.hand.filter((t) => t.id !== tile.id),
          )
        : [];
    // Secondary shape preferences only. Legal patterns above come from the ruleset.
    const pungSupport = remaining.reduce((sum, n) => sum + (n >= 2 ? Math.min(n, 3) : 0), 0);
    const liveWaits = legalWaits.filter((wait) => wait.unknown > 0);
    const priorities = [
      -shanten,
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
        effectiveFaces,
        effectiveFaceCount: effectiveFaces.length,
        effectiveTileCount,
        estimatedEffectiveInWall: effectiveTileCount * wallShare,
        legalWaits,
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
