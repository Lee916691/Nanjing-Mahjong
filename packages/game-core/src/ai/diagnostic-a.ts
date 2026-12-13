import { threePure } from '../meld.js';
import type { OrdinaryHandTile } from '../state.js';
import { evaluateDiscards, faces } from './discard.js';
import type { AiObservation } from './observation.js';
import { targetRoutes } from './peng-routes.js';
import { publicMouth } from './peng.js';
import { countFaces, faceIndex } from './shanten.js';

export function diagnoseDiscard(
  observation: AiObservation,
  selectedTileId: OrdinaryHandTile['id'],
  exclusions: readonly string[],
) {
  const { hand, legalDiscards, melds, allMelds } = observation;
  if (
    !legalDiscards.some((t) => t.id === selectedTileId) ||
    legalDiscards.some((t) => !hand.some((h) => h.id === t.id && faceIndex(h) === faceIndex(t)))
  ) {
    throw new RangeError('Invalid legal discard entity');
  }
  const knownCounts = [...observation.knownCounts];
  const visible = countFaces([...hand, ...allMelds.flatMap((m) => m.tiles)]);
  if (
    knownCounts.length !== faces.length ||
    knownCounts.some((n, i) => !Number.isInteger(n) || n < visible[i]! || n > 4)
  ) {
    throw new RangeError('Invalid known counts');
  }

  const candidates = evaluateDiscards(observation).map(
    ({ tileId, shanten, standard, sevenPairs, legalUnknown, structuralWaits }) => {
      // The discarded copy remains publicly known after leaving the hand.
      const after = {
        ...observation,
        hand: hand.filter((t) => t.id !== tileId),
        legalDiscards: [],
      };
      const routes = targetRoutes(after).map(({ name, shanten, improving }) => ({
        name,
        shanten,
        improving: knownCounts.flatMap((known, index) =>
          known < 4 && improving & (1 << index) ? [{ index, unknown: 4 - known }] : [],
        ),
      }));
      return { tileId, shanten, standard, sevenPairs, legalUnknown, structuralWaits, routes };
    },
  );
  return {
    selectedTileId,
    exclusions: [...exclusions],
    knownCounts,
    threePure: threePure(melds),
    mouth: publicMouth(observation),
    candidates,
  };
}
