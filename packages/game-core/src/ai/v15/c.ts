import type { OrdinaryHandTile } from '../../state.js';
import { attackExclusions } from '../attack-turns.js';
import { createAiObservation, type AiObservation } from '../observation.js';
import type { yuque142Turns } from '../offense.js';
import { projectOrdinaryDraw } from '../peng.js';
import { targetRoutes } from '../peng-routes.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';
import { quote } from './b-quote.js';

type Turns = ReturnType<typeof yuque142Turns>;
type Route = { name: string; shanten: number; improving: number };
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
function distinct(tiles: readonly OrdinaryHandTile[]) {
  const unique = new Map<number, OrdinaryHandTile>();
  for (const t of tiles) {
    const i = faceIndex(t),
      p = unique.get(i);
    if (!p || t.id < p.id) unique.set(i, t);
  }
  return [...unique.values()].sort((a, b) => faceIndex(a) - faceIndex(b));
}
function without(o: AiObservation, tile: OrdinaryHandTile): AiObservation {
  const hand = o.hand.filter((t) => t.id !== tile.id);
  if (hand.length !== o.hand.length - 1) throw Error('Invalid C discard projection');
  return { ...o, hand, legalDiscards: [], passHu: false };
}
function mask(rs: Route[], distance: number) {
  return rs.reduce((m, r) => (r.shanten === distance ? m | r.improving : m), 0);
}
function live(o: AiObservation, bits: number) {
  return o.knownCounts.flatMap((n, index) =>
    n < 4 && bits & (1 << index) ? [{ index, unknown: 4 - n }] : [],
  );
}
export function compare(o: AiObservation, baseline: string) {
  const skip = (reason: string) => ({ chosen: baseline, reason });
  const first = o.legalDiscards.find((t) => t.id === baseline);
  if (!first) throw Error('Illegal C baseline');
  const tiles = distinct(o.legalDiscards);
  if (tiles.length < 2) return skip('single');
  if (tiles.length > 12) return skip('budget');
  if (o.wallCount - 20 + o.visibleFlowers < 16) return skip('wall');
  const evaluate = createHandEvaluator(o.melds);
  const distance = evaluate(countFaces(without(o, first).hand)).shanten;
  if (distance !== 1 && distance !== 2) return skip('distance');
  const options = [first, ...tiles.filter((t) => faceIndex(t) !== faceIndex(first))].flatMap(
    (tile) => {
      const after = without(o, tile),
        shape = evaluate(countFaces(after.hand));
      return shape.shanten === distance ? [{ tile, after, shape }] : [];
    },
  );
  if (options.length < 2) return skip('single-route');
  if (options.length > 5) return skip('budget');
  const plans = options.map((p) => {
    const targets = routes(p.after),
      sync = mask(targets, distance),
      convert = mask(targets, distance + 1);
    const draws = live(o, p.shape.improving | convert);
    return { ...p, targets, sync, convert, draws };
  });
  if (!plans.some((p) => p.sync || p.convert)) return skip('no-target');
  if (plans.reduce((n, p) => n + p.draws.length, 0) > (distance === 1 ? 36 : 80))
    return skip('budget');
  const restricted = o.flowers.length < 4 && o.melds.some((m) => m.type === 'peng');
  let cuts = 0,
    quotes = 0;
  type Wait = { index: number; unknown: number; sources: ReturnType<typeof quote> };
  type Branch = {
    index: number;
    unknown: number;
    kind: string;
    value: number;
    discard?: string;
    waits?: Wait[];
    width?: number;
  };
  const rows = [];
  for (const p of plans) {
    const branches: Branch[] = [];
    let value = 0;
    for (const draw of p.draws) {
      const bit = 1 << draw.index,
        direct = !!(bit & p.shape.improving);
      let best: Branch = { ...draw, kind: direct ? 'structure' : 'conversion', value: 0 };
      if (direct && distance === 2) {
        best.value = p.sync & bit ? 1.6 : restricted ? 0.4 : 1;
      } else {
        const next = projectOrdinaryDraw(p.after, draw.index, p.tile);
        const alternatives = direct
          ? distinct(next.hand)
          : options.filter((q) => q.tile.id !== p.tile.id).map((q) => q.tile);
        for (const tile of alternatives) {
          if (++cuts > 360) return skip('budget');
          const standing = without(next, tile),
            shape = evaluate(countFaces(standing.hand));
          if (!direct) {
            if (shape.shanten !== distance) continue;
            const improved = routes(standing).filter((r) =>
              p.targets.some(
                (t) => t.name === r.name && t.shanten === distance + 1 && t.improving & bit,
              ),
            );
            const width = live(standing, mask(improved, distance)).reduce(
              (n, x) => n + x.unknown,
              0,
            );
            const gain = 0.5 * Math.min(1, width / 20);
            if (gain > best.value) best = { ...best, value: gain, width, discard: tile.id };
            continue;
          }
          if (shape.shanten !== 0) continue;
          let gain = 0;
          const waits: Wait[] = [];
          for (const wait of live(standing, shape.improving)) {
            if (++quotes > 48) return skip('budget');
            const sources = quote(standing, wait.index);
            sources.forEach((r, i) => {
              if (r) gain += (r.income * wait.unknown * (i === o.playerIndex ? 1 : 0.35)) / 1000;
            });
            waits.push({ ...wait, sources });
          }
          if (gain > best.value) best = { ...best, value: gain, waits, discard: tile.id };
        }
      }
      branches.push(best);
      value += draw.unknown * best.value;
    }
    if (!Number.isFinite(value)) throw Error('Invalid C value');
    rows.push({ tileId: p.tile.id, targets: p.targets, branches, value });
  }
  const base = rows[0]!;
  let best = base;
  for (const row of rows) if (row.value > base.value * 1.1 && row.value > best.value) best = row;
  return {
    chosen: best.tileId,
    reason: base === best ? 'retain' : 'development',
    distance,
    rows,
    cuts,
    quotes,
    restricted,
    depth: 1,
    delta: best.value - base.value,
  };
}
export function extend(previous: Turns): Turns {
  return {
    reaction: previous.reaction,
    discard(...args) {
      const old = previous.discard(...args),
        [g, , debug, plan] = args,
        seat = g.currentPlayerIndex;
      if (
        old.action.type !== 'DISCARD_TILE' ||
        old.fallback ||
        g.players.length !== 4 ||
        g.ruleSetId !== 'nanjing-open' ||
        g.legacyThreeMouth ||
        g.players[seat]!.melds.length > 2 ||
        g.gangPackage.status === 'active' ||
        attackExclusions(g, !!plan).length ||
        g.specialDiscardTracking.windSequences[seat]!.winds.length >= 2 ||
        g.specialDiscardTracking.followDiscard?.followerCount === 2
      )
        return old;
      const baseline = old.action.tileId,
        result = compare(createAiObservation(g), baseline);
      if (result.reason === 'distance') return old;
      const { chosen, reason } = result;
      return {
        ...old,
        action: { type: 'DISCARD_TILE', tileId: chosen },
        attack: { baseline, report: { chosen, reason } },
        analysis: debug ? { baseline, ...result } : undefined,
      };
    },
  };
}
