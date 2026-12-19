import type { GameAction } from '../actions.js';
import { hongActions, hongDeck, type HongGame, type HongTile } from '../rules/hongzhong.js';
import { combineSuitDistances, faceIndex, suitDistances } from './shanten.js';
import { isolatedValue } from './tingfeng-search.js';
import { estimatePace } from './tingfeng/pace.js';

export const hongYuque = { name: '红中雨雀1.0.0', version: '1.0.0' } as const;

const red = 27;
const redMask = 1 << red;
const allFaces = (1 << (red + 1)) - 1;
const indexOf = (tile: HongTile) => (tile.category === 'number' ? faceIndex(tile) : red);

export function hongCounts(hand: readonly HongTile[]) {
  const counts = Array<number>(red + 1).fill(0);
  for (const tile of hand) counts[indexOf(tile)]!++;
  return counts;
}

export function observeHong(game: HongGame, seat: number) {
  const player = game.players[seat]!;
  const counts = hongCounts(player.hand);
  const known = counts.slice();
  // A claimed discard has already left its river. The pending discard is still there.
  for (const other of game.players) {
    for (const tile of other.discards) known[faceIndex(tile)]!++;
    for (const meld of other.melds) known[faceIndex(meld.tiles[0]!)]! += meld.tiles.length;
  }
  const stock = known.map((n) => 4 - n);
  const actions = hongActions(game, seat);
  return {
    hand: player.hand,
    counts,
    known,
    stock,
    pool: stock.reduce((sum, n) => sum + n, 0),
    actions,
    melds: player.melds.length,
    wallCount: game.wall.length,
    offered: game.window && faceIndex(game.window.tile),
    passedHu: player.passedHu,
  };
}

type Observation = ReturnType<typeof observeHong>;
const noFixed = Array<number>(9).fill(0);
const profiles = new Map<number, ReturnType<typeof suitDistances>>();

function profile(counts: number[], start: number, needed: number) {
  let key = needed;
  for (let i = start; i < start + 9; i++) key = key * 5 + counts[i]!;
  let value = profiles.get(key);
  if (!value) {
    // A red may complete e.g. a triplet and pair on four natural copies.
    // Physical availability is applied separately when counting live outs.
    value = suitDistances(counts.slice(start, start + 9), noFixed, needed, true, 8);
    if (profiles.size >= 16000) profiles.clear();
    profiles.set(key, value);
  }
  return value;
}

// Evaluate a standing hand (13 minus three per open set). Masks are unions
// over equally fast completions. Red is always an effective draw.
export function hongShape(counts: number[], melds: number) {
  const needed = 4 - melds;
  let combined = profile(counts, 0, needed);
  for (const start of [9, 18]) {
    combined = combineSuitDistances(combined, profile(counts, start, needed), start);
  }
  const target = combined[2 * needed + 1]!;
  const wild = counts[red]!;
  const ordinary = target.missing - 1 - wild;
  let pairs = 0;
  let odd = 0;
  if (!melds) {
    for (let i = 0; i < red; i++) {
      pairs += Math.floor(counts[i]! / 2);
      if (counts[i]! % 2) odd |= 1 << i;
    }
  }
  // Surplus wildcards can pair with any draw.
  const seven = melds ? Infinity : 6 - pairs - wild;
  const shanten = Math.max(0, Math.min(ordinary, seven));
  let improving = redMask;
  if (ordinary === shanten) improving |= target.improving;
  if (seven === shanten) improving |= odd;
  if (seven < 0) improving = allFaces;
  const wins = shanten === 0 ? improving : wild === 3 ? redMask : 0;
  const ron = !wild && seven === 0 ? odd : 0;
  return { shanten, improving, wins, ron };
}

type Shape = ReturnType<typeof hongShape>;

const faces = hongDeck()
  .filter((tile) => tile.copy === 1)
  .sort((a, b) => indexOf(a) - indexOf(b));

export function hongWaits(game: HongGame, seat: number) {
  const afterDiscard = new Map<string, HongTile[]>();
  const waits: HongTile[] = [];
  if (game.result || !game.wall.length) return { waits, afterDiscard };
  const { hand, melds, counts, stock, actions } = observeHong(game, seat);
  const liveFaces = (standing: number[]) => {
    // A non-dealer dealt all four reds wins on the first draw, regardless of shape.
    const wins = standing[red] === 4 ? allFaces : hongShape(standing, melds).wins;
    return faces.filter((_, i) => stock[i]! > 0 && (wins & (1 << i)) !== 0);
  };
  if (hand.length === 13 - 3 * melds) return { waits: liveFaces(counts), afterDiscard };

  // The cut moves from hand to river, so the visible stock stays the same.
  const byFace = new Map<number, HongTile[]>();
  for (const action of actions) {
    if (action.type !== 'DISCARD_TILE') continue;
    const cut = indexOf(hand.find((tile) => tile.id === action.tileId)!);
    const winning = byFace.get(cut) ?? liveFaces(remove(counts, cut, 1));
    byFace.set(cut, winning);
    if (winning.length) afterDiscard.set(action.tileId, winning);
  }
  return { waits, afterDiscard };
}

function width(shape: Shape, stock: number[], passedHu = false) {
  let outs = 0;
  for (let mask = shape.improving; mask; mask &= mask - 1) {
    const index = 31 - Math.clz32(mask & -mask);
    const canRon = !passedHu && (shape.ron & (1 << index)) !== 0;
    outs += stock[index]! * (canRon ? 4 : 1);
  }
  return outs;
}

function remove(counts: number[], index: number, amount: number) {
  const next = counts.slice();
  next[index]! -= amount;
  return next;
}

// Try every legal follow-up discard after one draw or peng. At one shanten
// the second step measures live winning draws, farther away it measures advances.
function nextWidth(counts: number[], melds: number, before: number, stock: number[]) {
  let best = 0;
  for (let cut = 0; cut < red; cut++) {
    if (!counts[cut]) continue;
    const next = hongShape(remove(counts, cut, 1), melds);
    if (next.shanten < before) best = Math.max(best, width(next, stock));
  }
  return best;
}

function pace(o: Observation, counts: number[], melds: number, shape = hongShape(counts, melds)) {
  const { pool } = o;
  const { shanten } = shape;
  const outs = width(shape, o.stock, o.passedHu);
  if (shanten === 0 || o.wallCount <= 4) return { shanten, turns: pool / outs, outs };

  const branches = [];
  for (const [index, copies] of o.stock.entries()) {
    if (!copies || !(shape.improving & (1 << index))) continue;
    if (shape.wins & (1 << index)) {
      branches.push({ index, copies, draw: 0, peng: null });
      continue;
    }
    const stock = remove(o.stock, index, 1);
    const drawn = counts.slice();
    drawn[index]!++;
    const drawWidth = nextWidth(drawn, melds, shape.shanten, stock);
    const pengWidth =
      index !== red && counts[index] === 2
        ? nextWidth(remove(counts, index, 2), melds + 1, shape.shanten, stock)
        : 0;
    branches.push({
      index,
      copies,
      draw: drawWidth ? (pool - 1) / drawWidth : null,
      peng: pengWidth ? (pool - 1) / pengWidth : null,
    });
  }
  const estimate = estimatePace(pool, branches);
  return { shanten, turns: estimate.total ?? Infinity, outs };
}

type Rating = ReturnType<typeof pace>;

function compare(a: Rating, b: Rating) {
  return a.shanten - b.shanten || a.turns - b.turns || b.outs - a.outs;
}

function bestDiscard(o: Observation, counts: number[], melds: number) {
  const rows = [];
  let minimum = Infinity;
  for (let cut = 0; cut < red; cut++) {
    if (!counts[cut]) continue;
    const standing = remove(counts, cut, 1);
    const shape = hongShape(standing, melds);
    minimum = Math.min(minimum, shape.shanten);
    rows.push({ cut, standing, shape });
  }
  let best: (Rating & { cut: number; isolation: number }) | undefined;
  for (const { cut, standing, shape } of rows) {
    if (shape.shanten !== minimum) continue;
    const isolation = isolatedValue(cut, counts, o.known) ?? Infinity;
    const row = { cut, isolation, ...pace(o, standing, melds, shape) };
    if (!best || (compare(row, best) || row.isolation - best.isolation) < 0) best = row;
  }
  if (!best) throw new Error('红中人机没有可选弃牌');
  return best;
}

function chooseReaction(o: Observation) {
  const response = (kind: string) =>
    o.actions.find((a) => a.type === 'SUBMIT_REACTION' && a.responseType === kind);
  const pass = response('pass')!;
  const gang = response('ming-gang');
  const peng = response('peng');
  const tile = o.offered!;
  if (o.counts[red] === 4) return gang ?? pass;
  const baseline = pace(o, o.counts, o.melds);
  if (gang) {
    const after = remove(o.counts, tile, 3);
    const replacement = pace(o, after, o.melds + 1);
    if (compare(replacement, baseline) <= 0) return gang;
  }
  if (!peng || baseline.shanten === 0) return pass;
  const claimed = bestDiscard(o, remove(o.counts, tile, 2), o.melds + 1);
  if (claimed.shanten >= baseline.shanten || !claimed.outs) return pass;
  // Compare both choices at the same horizon. The claim already saves a step.
  return o.pool / claimed.outs < baseline.turns ? peng : pass;
}

function chooseTurn(o: Observation) {
  const discard = bestDiscard(o, o.counts, o.melds);
  const tile = o.hand.find((t) => indexOf(t) === discard.cut)!;
  let choice = o.actions.find((a) => a.type === 'DISCARD_TILE' && a.tileId === tile.id)!;
  let best: Rating = discard;
  for (const action of o.actions) {
    if (action.type !== 'DECLARE_AN_GANG' && action.type !== 'DECLARE_BU_GANG') continue;
    const concealed = action.type === 'DECLARE_AN_GANG';
    const face = concealed
      ? action.tileFace
      : o.hand.find((t) => t.category === 'number' && t.suit + '-' + t.rank === action.meldId);
    if (face?.category !== 'number') continue;
    const counts = remove(o.counts, faceIndex(face), concealed ? 4 : 1);
    const melds = o.melds + Number(concealed);
    const replacement = pace(o, counts, melds);
    // Equal shape and pace favor the immediate replacement draw.
    if (compare(replacement, best) <= 0) {
      choice = action;
      best = replacement;
    }
  }
  return choice;
}

export function decideHongYuque(game: HongGame, seat: number): GameAction {
  const o = observeHong(game, seat);
  if (!o.actions.length) throw new Error('当前没有红中人机操作');
  const win = o.actions.find(
    (a) =>
      a.type === 'DECLARE_SELF_DRAW_HU' ||
      (a.type === 'SUBMIT_REACTION' && a.responseType === 'hu'),
  );
  if (win) return win;
  return o.offered === undefined ? chooseTurn(o) : chooseReaction(o);
}
