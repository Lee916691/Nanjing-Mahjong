import { threePure, type Meld } from '../../meld.js';
import type { GameState, OrdinaryHandTile } from '../../state.js';
import { publicThreats } from '../defense.js';
import { faces } from '../discard.js';
import { projectedPengObservation } from '../kong.js';
import { createAiObservation, type AiObservation } from '../observation.js';
import type { yuque142Turns } from '../offense.js';
import { publicMouth } from '../peng.js';
import { countFaces, createHandEvaluator, faceIndex } from '../shanten.js';
import { compare } from './b.js';
import { quote } from './b-quote.js';

const category = (t: (typeof faces)[number]) => (t.category === 'wind' ? 'wind' : t.suit);
type Turns = ReturnType<typeof yuque142Turns>;
type Forecast = { net: number; wins: number };
type Kong = { kind: 'ming-gang' | 'an-gang' | 'bu-gang'; index: number; forecast: Forecast };
type Kind = Kong['kind'] | 'peng' | 'pass' | 'discard';
function forecast(a: unknown) {
  if (!a || typeof a !== 'object' || !('kong' in a)) return;
  const f = a.kong;
  if (
    f &&
    typeof f === 'object' &&
    'net' in f &&
    typeof f.net === 'number' &&
    'wins' in f &&
    typeof f.wins === 'number'
  )
    return { net: f.net, wins: f.wins };
}
function robbery(o: AiObservation, i: number) {
  const face = faces[i]!;
  if (face.category === 'wind') return 0;
  const ways = [
    [-2, -1],
    [-1, 1],
    [1, 2],
  ].filter((pair) =>
    pair.every((k) => face.rank + k >= 1 && face.rank + k <= 9 && o.knownCounts[i + k]! < 4),
  );
  return ways.length * (o.wallCount - (20 - o.visibleFlowers) <= 20 ? 0.06 : 0.04);
}
// Public standing shape if the replacement is discarded. No hypothetical draw entity.
function anchor(o: AiObservation, k: Kong) {
  const selected = o.hand.filter((t) => faceIndex(t) === k.index);
  const hand = o.hand.filter((t) => faceIndex(t) !== k.index);
  const melds = [...o.melds];
  if (k.kind === 'an-gang') melds.push({ id: 'd-concealed', type: k.kind, tiles: selected });
  else {
    const index = melds.findIndex((m) => m.type === 'peng' && faceIndex(m.tiles[0]!) === k.index);
    const m = melds[index];
    if (!m) throw Error('Missing D pung');
    melds[index] = { ...m, type: k.kind, tiles: [...m.tiles, ...selected] };
  }
  const allMelds: Meld[] = [...o.allMelds.filter((m) => !o.melds.includes(m)), ...melds];
  if (melds.some((m) => m.type !== 'peng' && m.tiles.length !== 4)) throw Error('Invalid D kong');
  return { ...o, hand, melds, allMelds, passHu: false, legalDiscards: [] };
}
function standing(
  o: AiObservation,
  kind: Kind,
  tile?: OrdinaryHandTile,
  evaluate = createHandEvaluator(o.melds),
) {
  const hand = tile ? o.hand.filter((t) => t.id !== tile.id) : o.hand;
  const after = { ...o, hand, legalDiscards: [], passHu: tile ? false : o.passHu };
  const counts = countFaces(hand),
    shape = evaluate(counts),
    pure = threePure(o.melds),
    mouth = publicMouth(o).status;
  const indexes = faces.flatMap((face, i) => {
    if (o.knownCounts[i] === 4) return [];
    const special = counts[i]! >= 2 && (mouth === 'active' || pure === category(face));
    return special || (shape.shanten === 0 && shape.improving & (1 << i)) ? [i] : [];
  });
  return { after, kind, tileId: tile?.id, indexes, mouth, pure, shape };
}
export function evaluateClaims(
  o: AiObservation,
  options:
    | { baseline: 'peng' | 'pass' | 'ming-gang'; peng: AiObservation; plan?: string; kong?: Kong }
    | { baseline: 'an-gang' | 'bu-gang'; kong: Kong },
) {
  const { baseline, kong } = options;
  const peng = 'peng' in options ? options.peng : undefined;
  const plan = 'plan' in options ? options.plan : undefined;
  const cut = peng ?? o;
  const tiles = new Map<number, OrdinaryHandTile>();
  for (const t of cut.legalDiscards) {
    const i = faceIndex(t),
      prior = tiles.get(i);
    if (!prior || t.id === plan || (prior.id !== plan && t.id < prior.id)) tiles.set(i, t);
  }
  if (tiles.size > 10) return { reason: 'budget' };
  const evaluate = createHandEvaluator(cut.melds);
  const choices = [...tiles]
    .sort(([a], [b]) => a - b)
    .map(([, t]) => standing(cut, peng ? 'peng' : 'discard', t, evaluate));
  if (peng) choices.unshift(standing(o, 'pass'));
  if (kong) choices.push(standing(anchor(cut, kong), kong.kind));
  if (choices.reduce((n, c) => n + c.indexes.length, 0) > 24) return { reason: 'budget' };
  if (choices.some((c) => c.shape.sevenPairs <= 1 && c.shape.sevenPairs <= c.shape.standard))
    return { reason: 'pairs' };
  const turns = Math.min(4, (o.wallCount - 20 + o.visibleFlowers) / 4),
    pool = o.knownCounts.reduce((sum, n) => sum + 4 - n, 0);
  const rows = choices.map(({ after, kind, tileId, indexes, mouth, pure, shape }) => {
    let natural = false,
      total = 0;
    const waits = indexes.map((index) => {
      const unknown = 4 - o.knownCounts[index]!,
        sources = quote(after, index),
        offer = pure === category(faces[index]!) ? 0.07 : 0.35;
      sources.forEach((r, i) => {
        if (!r) return;
        if (!r.kind.endsWith('-special')) natural = true;
        total += unknown * r.income * (i === o.playerIndex ? 1 : offer);
      });
      return { index, unknown, sources };
    });
    const live = (total * turns) / pool;
    const f = kong?.kind === kind ? kong.forecast : undefined,
      rob = kong && kind === 'bu-gang' ? robbery(o, kong.index) : 0;
    const value = f ? (1 - rob) * (f.net + (1 - f.wins) * live) - rob * 300 : live;
    if (!Number.isFinite(value)) throw Error('Nonfinite D estimate');
    return {
      kind,
      tileId,
      shanten: shape.shanten,
      closed: after.melds.every((m) => m.type !== 'peng'),
      mouth,
      pure,
      waits,
      natural,
      live,
      rob,
      forecast: f,
      value,
    };
  });
  const base = rows.find((r) => r.kind === baseline && r.tileId === plan);
  if (!base) throw Error('Illegal D baseline');
  let best = base;
  for (const r of rows)
    if (
      r.live > 0 &&
      (!base.natural || r.natural) &&
      r.value > base.value + Math.max(3, 0.1 * Math.abs(base.value)) &&
      r.value > best.value
    )
      best = r;
  return {
    reason: best === base ? 'retain' : 'claim-receipts',
    baseline,
    rows,
    chosen: best.kind,
    tileId: best.tileId,
    delta: best.value - base.value,
    depth: 1,
  };
}
function eligible(g: GameState, s: number) {
  return (
    g.players.length === 4 &&
    g.ruleSetId === 'nanjing-open' &&
    !g.legacyThreeMouth &&
    !g.diHuDeclarations?.declarations.length &&
    g.specialDiscardTracking.windSequences[s]!.winds.length < 2 &&
    g.specialDiscardTracking.followDiscard?.followerCount !== 2 &&
    !publicThreats(g, s).length
  );
}
const enough = (o: AiObservation) => o.wallCount - 20 + o.visibleFlowers >= 8;
export function extend(previous: Turns): Turns {
  return {
    reaction(g, s, random, debug, observe) {
      const w = g.reactionWindow,
        legal = w?.availableReactions.find((a) => a.playerIndex === s)?.responseTypes;
      const ming = legal?.includes('ming-gang');
      const prior = previous.reaction(g, s, random, debug || ming, observe),
        old = debug ? prior : { ...prior, analysis: undefined };
      if (!legal || g.players.length !== 4 || g.ruleSetId !== 'nanjing-open') return old;
      if (old.action.type === 'SUBMIT_REACTION' && old.action.responseType === 'hu') return old;
      if (legal.includes('hu'))
        return { action: { type: 'SUBMIT_REACTION', playerIndex: s, responseType: 'hu' } };
      if (
        w?.source !== 'discard' ||
        w.discardedTile.category === 'flower' ||
        !legal.includes('peng') ||
        !legal.includes('pass') ||
        g.players[s]!.melds.length > 2 ||
        g.gangPackage.status === 'active' ||
        !eligible(g, s)
      )
        return old;
      const o = createAiObservation(g, s);
      if (!enough(o)) return old;
      const f = forecast(prior.analysis);
      if (ming && !f) return old;
      const a = old.action;
      if (a.type !== 'SUBMIT_REACTION' || a.responseType === 'hu') return old;
      if (
        a.responseType === 'peng' &&
        (!old.plan || old.plan.playerIndex !== s || old.plan.claimedTileId !== w.discardedTile.id)
      )
        throw Error('Invalid D peng plan');
      const result = evaluateClaims(o, {
        baseline: a.responseType,
        peng: projectedPengObservation(g, s),
        plan: old.plan?.tileId,
        kong:
          ming && f
            ? { kind: 'ming-gang', index: faceIndex(w.discardedTile), forecast: f }
            : undefined,
      });
      const responseType = result.chosen ?? a.responseType;
      if (
        responseType === 'an-gang' ||
        responseType === 'bu-gang' ||
        responseType === 'discard' ||
        !legal.includes(responseType)
      )
        throw Error('Illegal D reaction');
      const plan =
        responseType === 'peng'
          ? {
              playerIndex: s,
              claimedTileId: w.discardedTile.id,
              tileId: result.tileId ?? old.plan!.tileId,
            }
          : undefined;
      const details = { ...result, strategy: 'D', plannedDiscard: plan?.tileId };
      if (responseType === 'ming-gang') {
        if (!prior.analysis || !('kong' in prior.analysis)) throw Error('Missing D forecast');
        const report = { ...details, chosen: responseType, kong: prior.analysis.kong } as const;
        return { action: { ...a, responseType }, analysis: debug ? report : undefined };
      }
      const report = { ...details, chosen: responseType };
      return { action: { ...a, responseType }, plan, analysis: debug ? report : undefined };
    },
    discard(g, random, debug, plan, observe) {
      const s = g.currentPlayerIndex,
        p = g.players[s]!;
      const possible =
        !plan &&
        p.melds.length <= 2 &&
        (p.buGangDrawProvenance.length > 0 || countFaces(p.hand).includes(4));
      const prior = previous.discard(g, random, debug || possible, plan, observe),
        old = debug ? prior : { ...prior, analysis: undefined };
      const a = old.action,
        source = g.selfDrawProvenance?.source;
      if (plan || old.fallback || !source || p.melds.length > 3) return old;
      if (a.type === 'DISCARD_TILE') {
        if (source === 'wall-head' || source === 'initial-dealer' || !eligible(g, s)) return old;
        const o = createAiObservation(g);
        if (!enough(o)) return old;
        const result =
          new Set(o.legalDiscards.map(faceIndex)).size > 10
            ? { chosen: a.tileId, reason: 'budget' }
            : compare(o, a.tileId, debug);
        return {
          ...old,
          action: { ...a, tileId: result.chosen },
          analysis: debug ? { ...result, baseline: a.tileId } : undefined,
        };
      }
      if (
        (a.type !== 'DECLARE_BU_GANG' && a.type !== 'DECLARE_AN_GANG') ||
        !possible ||
        g.gangPackage.status === 'active' ||
        !eligible(g, s)
      )
        return old;
      const f = forecast(prior.analysis),
        o = createAiObservation(g);
      if (!f || !enough(o)) return old;
      const kind = a.type === 'DECLARE_AN_GANG' ? 'an-gang' : 'bu-gang';
      const index = faceIndex(
        a.type === 'DECLARE_AN_GANG'
          ? a.tileFace
          : o.melds.find((m) => m.id === a.meldId)!.tiles[0]!,
      );
      const result = evaluateClaims(o, { baseline: kind, kong: { kind, index, forecast: f } });
      return {
        ...old,
        action: result.tileId ? { type: 'DISCARD_TILE', tileId: result.tileId } : a,
        analysis: debug ? result : undefined,
      };
    },
  };
}
