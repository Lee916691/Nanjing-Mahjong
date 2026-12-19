import type { Meld } from '../meld.js';
import { NUMBER_TILE_SUITS, WIND_TILE_KINDS } from '../state.js';
import type { OrdinaryTileFace } from '../state.js';

export function faceIndex(face: OrdinaryTileFace): number {
  if (face.category === 'number') {
    const suit = NUMBER_TILE_SUITS.indexOf(face.suit);
    if (suit >= 0 && Number.isInteger(face.rank) && face.rank >= 1 && face.rank <= 9)
      return suit * 9 + face.rank - 1;
  } else if (face.category === 'wind') {
    const wind = WIND_TILE_KINDS.indexOf(face.wind);
    if (wind >= 0) return 27 + wind;
  }
  throw new RangeError('Invalid ordinary tile face');
}

export function countFaces(tiles: readonly OrdinaryTileFace[]): number[] {
  const counts: number[] = Array(31).fill(0);
  for (const tile of tiles) {
    const index = faceIndex(tile);
    counts[index] = counts[index]! + 1;
    if (counts[index] > 4) throw new RangeError('More than four copies of a face');
  }
  return counts;
}

interface Distance {
  missing: number;
  // Union of deficient faces over equally close target hands.
  improving: number;
}
const empty: Distance = { missing: 0, improving: 0 };
const impossible: Distance = { missing: Infinity, improving: 0 };

function consider(best: Distance, missing: number, improving: number) {
  if (missing < best.missing) {
    best.missing = missing;
    best.improving = improving;
  } else if (missing === best.missing) best.improving |= improving;
}

// A sequence starting here consumes one tile at each of the next two ranks.
// The two carry values make the remaining suffix independent of earlier choices.
export function suitDistances(
  counts: readonly number[],
  fixed: readonly number[],
  maxMelds: number,
  sequencesAllowed = true,
  faceCapacity = 4,
) {
  const memo = new Map<number, Distance>();
  function visit(
    rank: number,
    melds: number,
    pair: number,
    due: number,
    nextDue: number,
  ): Distance {
    if (melds + pair + due + nextDue === 0) return empty;
    if (rank === counts.length) return impossible;
    const key = (((rank * 5 + melds) * 2 + pair) * 5 + due) * 5 + nextDue;
    const cached = memo.get(key);
    if (cached) return cached;
    const best = { ...impossible };
    const capacity = faceCapacity - fixed[rank]! - due;
    const canStartSequence = sequencesAllowed && counts.length === 9 && rank <= 6;
    for (let head = 0; head <= pair; head++) {
      for (let pung = 0; pung <= Math.min(1, melds); pung++) {
        const same = 2 * head + 3 * pung;
        const runs = Math.min(capacity - same, canStartSequence ? melds - pung : 0);
        for (let sequences = 0; sequences <= runs; sequences++) {
          const deficit = Math.max(0, due + same + sequences - counts[rank]!);
          const rest = visit(
            rank + 1,
            melds - pung - sequences,
            pair - head,
            nextDue + sequences,
            sequences,
          );
          consider(best, deficit + rest.missing, rest.improving | (deficit ? 1 << rank : 0));
        }
      }
    }
    memo.set(key, best);
    return best;
  }
  return Array.from({ length: (maxMelds + 1) * 2 }, (_, slot) =>
    visit(0, Math.floor(slot / 2), slot % 2, 0, 0),
  );
}

// Slots 2*m+p encode m melds and p heads. Allow exactly one head across the groups.
export function combineSuitDistances(combined: Distance[], profile: Distance[], start: number) {
  const next = Array.from({ length: profile.length }, () => ({ ...impossible }));
  for (let a = 0; a < combined.length; a++) {
    for (let b = 0; a + b < next.length; b++) {
      if ((a & b & 1) !== 0) continue;
      const left = combined[a]!,
        right = profile[b]!;
      consider(
        next[a + b]!,
        left.missing + right.missing,
        left.improving | (right.improving << start),
      );
    }
  }
  return next;
}

// Profiles contain only mathematical face counts and capacity constraints.
const sharedProfiles = new Map<number, Distance[]>();
export function createHandEvaluator(melds: readonly Meld[], reuseProfiles = true) {
  const needed = 4 - melds.length;
  if (needed < 0) throw new RangeError('Too many fixed melds');
  const fixed = countFaces(melds.flatMap((meld) => meld.tiles));
  const cache = reuseProfiles ? sharedProfiles : new Map<number, Distance[]>();
  const fixedGroups = Array.from({ length: 4 }, (_, suit) => fixed.slice(9 * suit, 9 * suit + 9));
  // Reserve nine base-5 digits for the concealed counts below each capacity key.
  const prefixes = fixedGroups.map(
    (group) =>
      ((group.reduce((v, n) => 5 * v + n, 0) * 5 + needed) * 2 + Number(group.length === 4)) *
      5 ** 9,
  );
  return (counts: readonly number[]) => {
    if (
      counts.length !== 31 ||
      counts.some((n, i) => !Number.isInteger(n) || n < 0 || n + fixed[i]! > 4)
    )
      throw new RangeError('Invalid ordinary face counts');
    const size = counts.reduce((a, b) => a + b, 0);
    if (size !== 3 * needed + 1 && size !== 3 * needed + 2)
      throw new RangeError('Invalid concealed hand size');
    let combined: Distance[] = [empty];
    for (let suit = 0; suit < 4; suit++) {
      const start = 9 * suit;
      const group = counts.slice(start, start + 9);
      const key = prefixes[suit]! + group.reduce((v, n) => 5 * v + n, 0);
      let profile = cache.get(key);
      if (!profile) {
        profile = suitDistances(group, fixedGroups[suit]!, needed);
        if (cache.size >= 16000) cache.clear();
        cache.set(key, profile);
      }
      combined = combineSuitDistances(combined, profile, start);
    }
    const standardTarget = combined[2 * needed + 1]!;
    const standard = standardTarget.missing - 1;
    let pairs = 0,
      oddFaces = 0;
    for (let i = 0; i < counts.length; i++) {
      pairs += Math.floor(counts[i]! / 2);
      if (counts[i]! % 2) oddFaces |= 1 << i;
    }
    const sevenPairs = melds.length ? Infinity : 6 - pairs;
    const shanten = Math.min(standard, sevenPairs);
    const improving =
      (standard === shanten ? standardTarget.improving : 0) |
      (sevenPairs === shanten ? oddFaces : 0);
    return {
      standard,
      standardImproving: standardTarget.improving,
      sevenPairs,
      shanten,
      improving,
    };
  };
}
