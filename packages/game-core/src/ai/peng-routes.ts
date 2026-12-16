import type { AiObservation } from './observation.js';
import { countFaces, faceIndex, suitDistances } from './shanten.js';

type Distance = { missing: number; improving: number };
type Target = 'all-pungs' | 'mixed-one-suit' | 'pure-one-suit';
const zero: Distance = { missing: 0, improving: 0 };
const unreachable = (): Distance => ({ missing: Infinity, improving: 0 });

function merge(best: Distance, missing: number, improving: number) {
  if (missing < best.missing) return { missing, improving };
  if (missing === best.missing) return { missing, improving: best.improving | improving };
  return best;
}

// One slot per pair. A quad may supply two pairs under the Nanjing rules.
function pairProfile(counts: number[], blocked: number[]) {
  let slots = [zero];
  for (const [i, n] of counts.entries()) {
    const next = Array.from({ length: 8 }, unreachable);
    for (const [k, d] of slots.entries()) {
      for (let p = 0; p <= 2 && k + p <= 7 && 2 * p <= 4 - blocked[i]!; p++) {
        const missing = Math.max(0, 2 * p - n);
        next[k + p] = merge(
          next[k + p]!,
          d.missing + missing,
          d.improving | (missing ? 1 << i : 0),
        );
      }
    }
    slots = next;
  }
  return slots;
}

const profiles = new Map<string, Distance[]>();
export function createRouteDistance(o: AiObservation) {
  const counts = countFaces(o.hand);
  const needed = 4 - o.melds.length;
  const groups = o.melds.map((m) => Math.floor(faceIndex(m.tiles[0]!) / 9));
  function profile(group: number, kind: 'ordinary' | 'pung' | 'pair') {
    const start = 9 * group;
    const own = counts.slice(start, start + 9);
    const blocked = own.map((n, i) => o.knownCounts[start + i]! - n);
    const key = [kind, needed, own.join(''), blocked.join('')].join('/');
    let value = profiles.get(key);
    if (!value) {
      value =
        kind === 'pair'
          ? pairProfile(own, blocked)
          : suitDistances(own, blocked, needed, kind === 'ordinary');
      if (profiles.size >= 16000) profiles.clear();
      profiles.set(key, value);
    }
    return value;
  }
  return (kind: 'ordinary' | 'pung' | 'pair', groupsUsed: number[], requireBoth = false) => {
    const pairs = kind === 'pair';
    let slots = [zero];
    const last = pairs ? 7 : needed * 2 + 1;
    for (const group of groupsUsed) {
      const part = profile(group, kind);
      // Mixed requires both a numbered tile and a wind somewhere in the finished hand.
      const minimum = requireBoth && !groups.includes(group) ? 1 : 0;
      const next = Array.from({ length: last + 1 }, unreachable);
      for (const [a, d] of slots.entries()) {
        if (!Number.isFinite(d.missing)) continue;
        for (let b = minimum; a + b <= last; b++) {
          if (!pairs && a & b & 1) continue;
          const right = part[b]!;
          next[a + b] = merge(
            next[a + b]!,
            d.missing + right.missing,
            d.improving | (right.improving << (9 * group)),
          );
        }
      }
      slots = next;
    }
    return slots[last]!;
  };
}

export function targetRoutes(o: AiObservation) {
  const needed = 4 - o.melds.length;
  const groups = o.melds.map((m) => Math.floor(faceIndex(m.tiles[0]!) / 9));
  const distance = createRouteDistance(o);
  const targets = new Map<Target, Distance>();
  function collect(name: Target, groupsUsed: number[], pairs = false) {
    const best = distance(
      pairs ? 'pair' : name === 'all-pungs' ? 'pung' : 'ordinary',
      groupsUsed,
      name === 'mixed-one-suit',
    );
    if (Number.isFinite(best.missing))
      targets.set(name, merge(targets.get(name) ?? unreachable(), best.missing, best.improving));
  }
  if (needed > 0) collect('all-pungs', [0, 1, 2, 3]);
  for (let suit = 0; suit < 3; suit++) {
    for (const mixed of [false, true]) {
      const allowed = mixed ? [suit, 3] : [suit];
      if (!groups.every((g) => allowed.includes(g))) continue;
      const name = mixed ? 'mixed-one-suit' : 'pure-one-suit';
      collect(name, allowed);
      if (!o.melds.length) collect(name, allowed, true);
    }
  }
  return [...targets].map(([name, d]) => ({
    name,
    shanten: d.missing - 1,
    improving: d.improving,
  }));
}

export type Route = { name: string; shanten: number; improving: number };
export function routes(o: AiObservation): Route[] {
  const result: Route[] = targetRoutes(o);
  if (o.melds.length) return result;
  // Each live odd face supplies one cheap pair. Further slots cost two copies apiece.
  let needed = 7,
    singles = 0,
    cheap = 0,
    doubles = 0,
    capacity = 0;
  for (const [i, n] of countFaces(o.hand).entries()) {
    needed -= Math.floor(n / 2);
    const left = 4 - o.knownCounts[i]!;
    const single = n % 2 && left > 0 ? 1 : 0;
    if (single) {
      singles++;
      cheap |= 1 << i;
    }
    if (left - single >= 2) doubles |= 1 << i;
    capacity += single + Math.floor((left - single) / 2);
  }
  if (capacity >= needed)
    result.push({
      name: 'seven-pairs',
      shanten: needed + Math.max(0, needed - singles) - 1,
      improving: cheap | (needed > singles ? doubles : 0),
    });
  return result;
}
