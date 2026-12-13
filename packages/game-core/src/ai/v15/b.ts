import { threePure } from '../../meld.js';
import type { OrdinaryHandTile } from '../../state.js';
import { attackExclusions } from '../attack-turns.js';
import { evaluateDiscards, faces } from '../discard.js';
import { createAiObservation, type AiObservation } from '../observation.js';
import { offenseDiscard, type yuque142Turns } from '../offense.js';
import { choose142 } from '../offense-142.js';
import { publicMouth } from '../peng.js';
import { targetRoutes } from '../peng-routes.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';
import { quote } from './b-quote.js';

type Turns = ReturnType<typeof yuque142Turns>;

export function compare(o: AiObservation, baseline: string, debug = false) {
  const skip = (reason: string) => ({ chosen: baseline, reason });
  const original = o.legalDiscards.find((t) => t.id === baseline);
  if (!original) throw Error('Illegal B baseline');
  const tiles = new Map<number, OrdinaryHandTile>();
  for (const t of o.legalDiscards) {
    const i = faceIndex(t),
      prev = tiles.get(i);
    if (!prev || t.id < prev.id) tiles.set(i, t);
  }
  tiles.set(faceIndex(original), original);
  if (tiles.size < 2) return skip('single');
  if (tiles.size > 12) return skip('budget');
  if (o.wallCount - (20 - o.visibleFlowers) < 4) return skip('wall');
  const evaluate = createHandEvaluator(o.melds),
    counts = countFaces(o.hand),
    pure = threePure(o.melds),
    active = publicMouth(o).status === 'active';
  function project(tile: OrdinaryHandTile) {
    const remaining = counts.slice();
    remaining[faceIndex(tile)]!--;
    const { shanten, improving } = evaluate(remaining);
    const indexes = faces.flatMap((f, i) => {
      if (o.knownCounts[i] === 4) return [];
      const pair =
        remaining[i]! >= 2 && (active || pure === (f.category === 'wind' ? 'wind' : f.suit));
      return pair || (shanten === 0 && improving & (1 << i)) ? [i] : [];
    });
    return { tileId: tile.id, shanten, indexes };
  }
  const base = project(original);
  if (base.shanten !== 0 && !active && !pure) return skip('not-ready');
  const plans = [
    base,
    ...[...tiles]
      .sort(([a], [b]) => a - b)
      .flatMap(([, t]) => (t === original ? [] : [project(t)])),
  ];
  if (plans.reduce((n, c) => n + c.indexes.length, 0) > 24) return skip('budget');
  if (!plans.slice(1).some((c) => c.indexes.length)) return skip('no-alternative');
  const rows = plans.map(({ tileId, shanten, indexes }) => {
    const after = {
      ...o,
      hand: o.hand.filter((t) => t.id !== tileId),
      legalDiscards: [],
      passHu: false,
    };
    let value = 0,
      natural = false;
    const waits = indexes.map((index) => {
      const sources = quote(after, index),
        unknown = 4 - o.knownCounts[index]!;
      const f = faces[index]!,
        offer = pure === (f.category === 'wind' ? 'wind' : f.suit) ? 0.07 : 0.35;
      sources.forEach((r, seat) => {
        if (!r) return;
        if (!r.kind.endsWith('-special')) natural = true;
        value += unknown * r.income * (seat === o.playerIndex ? 1 : offer);
      });
      return { index, unknown, sources, offer };
    });
    const routes = debug
      ? targetRoutes(after).map(({ name, shanten }) => ({ name, shanten }))
      : undefined;
    return { tileId, shanten, waits, value, natural, routes };
  });
  const first = rows[0]!;
  let best = first;
  for (const row of rows)
    if ((!first.natural || row.natural) && row.value > first.value * 1.1 && row.value > best.value)
      best = row;
  return {
    chosen: best.tileId,
    reason: best === first ? 'retain' : 'receipts',
    rows,
    delta: best.value - first.value,
    depth: 1,
  };
}
function wrap(previous: Turns, control: boolean): Turns {
  return {
    reaction: previous.reaction,
    discard(...args) {
      const old = previous.discard(...args),
        [g, , debug, plan] = args,
        seat = g.currentPlayerIndex,
        n = g.players[seat]!.melds.length;
      if (
        old.fallback ||
        old.action.type !== 'DISCARD_TILE' ||
        g.players.length !== 4 ||
        g.ruleSetId !== 'nanjing-open' ||
        g.legacyThreeMouth ||
        n > 3 ||
        (control && n !== 3) ||
        g.gangPackage.status === 'active' ||
        attackExclusions(g, !!plan).length
      )
        return old;
      const baseline = old.action.tileId,
        o = createAiObservation(g);
      function minimalChoice() {
        const id = offenseDiscard(o, g.specialDiscardTracking.windSequences[seat]!.winds, 'C');
        if (!g.specialDiscardTracking.followDiscard) return id;
        const rows = evaluateDiscards(o),
          first = rows[0]!;
        const candidates = rows.filter(
          (r) => r.shanten === first.shanten && (!first.legalUnknown || r.legalUnknown),
        );
        return candidates.length < 2
          ? id
          : choose142(
              'S',
              g,
              o,
              candidates,
              candidates.find((r) => r.tileId === id)!,
            ).tileId;
      }
      const result = control
        ? { chosen: minimalChoice(), reason: 'minimal' }
        : compare(o, baseline, debug);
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
export function minimal(previous: Turns): Turns {
  return wrap(previous, true);
}
export function extend(previous: Turns): Turns {
  return wrap(previous, false);
}
