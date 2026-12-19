import type { GameAction, ReactionResponseType } from '../actions.js';
import type { NumberTile, FourCopyFlowerTile, OrdinaryTileFace } from '../state.js';
import { NUMBER_TILE_SUITS } from '../state.js';
import { createNanjingMahjongDeck } from '../reducer.js';

export type HongTile = NumberTile | (FourCopyFlowerTile & { flower: 'red-center' });
export const hongRules = { playerCount: 4, totalEffectiveDealerTurns: 16 } as const;
const seats = [0, 1, 2, 3];
type Kong = 'ming-gang' | 'an-gang' | 'bu-gang';
interface HongMeld {
  type: 'peng' | Kong;
  tiles: NumberTile[];
  from?: number;
  claimed?: string;
}
interface HongPlayer {
  hand: HongTile[];
  discards: NumberTile[];
  melds: HongMeld[];
  passedKongs: string[];
  passedHu: boolean;
}
interface HongWindow {
  source: 'discard' | 'bu-gang';
  tile: NumberTile;
  offers: Record<number, ReactionResponseType[]>;
}
export interface HongGame {
  hand: number;
  dealer: number;
  current: number;
  wall: HongTile[];
  players: HongPlayer[];
  scores: number[];
  source: 'initial' | 'wall' | 'tail' | 'peng';
  drawn?: HongTile;
  lastDiscard?: NumberTile;
  window?: HongWindow;
  result?: { winners: number[]; dealer: number; from: number | null; summary: string };
}

export interface HongScore {
  type: 'score';
  reason: string;
  seat: number;
  payers: number[];
  amount: number;
  win?: HongTile;
  codes?: HongTile[];
}
export type HongEvent =
  | HongScore
  | { type: 'tile-discarded' | 'an-gang'; seat: number; tile: NumberTile }
  | { type: 'tile-drawn'; seat: number }
  | { type: 'peng' | 'ming-gang' | 'bu-gang'; seat: number; fromSeat: number; tile: NumberTile };

export function hongDeck(): HongTile[] {
  return createNanjingMahjongDeck().filter(
    (t): t is HongTile =>
      t.category === 'number' || (t.category === 'flower' && t.flower === 'red-center'),
  );
}

const key = (tile: NumberTile) => tile.suit + '-' + tile.rank;
const isNumber = (tile: HongTile): tile is NumberTile => tile.category === 'number';
const hasRed = (hand: HongTile[]) => hand.some((t) => !isNumber(t));
const fourRed = (hand: HongTile[]) => hand.filter((t) => !isNumber(t)).length === 4;

// Split off a group containing the lowest remaining face. A wildcard can
// precede that face in a sequence, including 8-9 with a missing 7.
function split(counts: number[], wild: number, pairNeeded: boolean): boolean {
  if (wild < 0) return false;
  const first = counts.findIndex((n) => n > 0);
  if (first < 0) return wild >= (pairNeeded ? 2 : 0);
  const remove = (indices: number[], pair: boolean) => {
    const rest = counts.slice();
    let remaining = wild;
    for (const i of indices) {
      const available = rest[i]!;
      if (available > 0) rest[i] = available - 1;
      else remaining--;
    }
    return split(rest, remaining, pair);
  };
  if (pairNeeded && remove([first, first], false)) return true;
  if (remove([first, first, first], pairNeeded)) return true;
  const suitStart = first - (first % 9);
  for (let i = Math.max(first - 2, suitStart); i <= Math.min(first, suitStart + 6); i++) {
    if (remove([i, i + 1, i + 2], pairNeeded)) return true;
  }
  return false;
}

export function hongPattern(hand: HongTile[], melds: number) {
  if (hand.length !== 14 - 3 * melds) return null;
  const counts = Array<number>(27).fill(0);
  let wild = 0;
  for (const t of hand) {
    if (isNumber(t)) counts[NUMBER_TILE_SUITS.indexOf(t.suit) * 9 + t.rank - 1]!++;
    else wild++;
  }
  if (!melds && counts.filter((n) => n % 2).length <= wild) return '七对';
  return split(counts, wild, true) ? '普通胡' : null;
}

export function isHongCodeHit(tile: HongTile) {
  return !isNumber(tile) || [1, 5, 9].includes(tile.rank);
}

export function hongPayment(codes: HongTile[]) {
  const hits = codes.filter(isHongCodeHit).length;
  return 10 + 10 * (hits === 0 && codes.length === 6 ? 6 : hits);
}

export function dealHong(deck: HongTile[], dealer: number, previous?: HongGame): HongGame {
  const wall = deck.slice();
  const players = seats.map((seat) => ({
    hand: wall.splice(0, seat === dealer ? 14 : 13),
    melds: [],
    discards: [],
    passedKongs: [],
    passedHu: false,
  }));
  return {
    hand: (previous?.hand ?? 0) + 1,
    dealer,
    current: dealer,
    players,
    wall,
    drawn: players[dealer]!.hand.at(-1),
    source: 'initial',
    scores: previous ? previous.scores.slice() : seats.map(() => 1000),
  };
}

function selfWin(game: HongGame) {
  const { hand, melds } = game.players[game.current]!;
  if (!game.drawn) return;
  const pattern = hongPattern(hand, melds.length);
  const four = fourRed(hand);
  if (!pattern && !four) return;
  if (game.source === 'initial') return { reason: '天胡', count: 0 };
  if (four) return { reason: '四红中', count: 0 };
  if (!game.wall.length) return { reason: '海底捞月', count: 0 };
  if (pattern === '七对')
    return hasRed(hand) ? { reason: '七对', count: 6 } : { reason: '硬七对', count: 0 };
  if (game.source === 'tail') return { reason: '杠上开花', count: 6 };
  return { reason: '自摸', count: hasRed(hand) ? 4 : 6 };
}

function sameTiles(player: HongPlayer, tile: NumberTile) {
  return player.hand.filter((t): t is NumberTile => isNumber(t) && key(t) === key(tile));
}

function kongOptions(game: HongGame) {
  const options = new Map<string, GameAction>();
  if (game.wall.length <= 4) return options;
  const playerIndex = game.current;
  const player = game.players[playerIndex]!;
  for (const tile of player.hand.filter(isNumber)) {
    const face = key(tile);
    if (player.passedKongs.includes(face) || options.has(face)) continue;
    const peng = player.melds.find((m) => m.type === 'peng' && key(m.tiles[0]!) === face);
    if (peng) options.set(face, { type: 'DECLARE_BU_GANG', playerIndex, meldId: face });
    else if (sameTiles(player, tile).length === 4) {
      const tileFace: OrdinaryTileFace = { category: 'number', suit: tile.suit, rank: tile.rank };
      options.set(face, { type: 'DECLARE_AN_GANG', playerIndex, tileFace });
    }
  }
  return options;
}

export function hongActions(game: HongGame, seat: number): GameAction[] {
  if (game.result) return [];
  if (game.window)
    return (game.window.offers[seat] ?? []).map((responseType) => ({
      type: 'SUBMIT_REACTION',
      playerIndex: seat,
      responseType,
    }));
  if (seat !== game.current) return [];
  const player = game.players[seat]!;
  const actions: GameAction[] = [];
  if (selfWin(game)) {
    actions.push({ type: 'DECLARE_SELF_DRAW_HU', playerIndex: seat });
    if (fourRed(player.hand) || !player.hand.some(isNumber)) return actions;
  }
  actions.push(...kongOptions(game).values());
  for (const tile of player.hand.filter(isNumber))
    actions.push({ type: 'DISCARD_TILE', tileId: tile.id });
  return actions;
}

function pay(game: HongGame, events: HongEvent[], score: HongScore) {
  for (const from of score.payers) {
    game.scores[from]! -= score.amount;
    game.scores[score.seat]! += score.amount;
  }
  events.push(score);
}

function finishSelf(game: HongGame, events: HongEvent[]) {
  const { reason, count } = selfWin(game)!;
  const codes = game.wall.splice(0, count);
  const seat = game.current;
  pay(game, events, {
    type: 'score',
    reason,
    seat,
    win: game.drawn!,
    payers: seats.filter((s) => s !== seat),
    amount: count ? hongPayment(codes) : 80,
    codes,
  });
  game.result = {
    winners: [seat],
    dealer: seat,
    from: null,
    summary: reason === '自摸' ? '自摸胡' : reason,
  };
}

export function forcedHongWin(game: HongGame) {
  if (game.result || game.window || !game.drawn) return false;
  const hand = game.players[game.current]!.hand;
  return fourRed(hand) || !hand.some(isNumber);
}

function draw(game: HongGame, seat: number, tail: boolean, events: HongEvent[]) {
  const tile = tail ? game.wall.pop() : game.wall.shift();
  if (!tile) {
    game.result = { winners: [], dealer: game.dealer, from: null, summary: '流局' };
    return;
  }
  game.current = seat;
  game.source = tail ? 'tail' : 'wall';
  game.drawn = tile;
  const player = game.players[seat]!;
  player.hand.push(tile);
  player.passedHu = false;
  events.push({ type: 'tile-drawn', seat });
}

function kong(game: HongGame, events: HongEvent[], type: Kong, tile: NumberTile, from?: number) {
  const seat = game.current;
  const player = game.players[seat]!;
  const tiles = sameTiles(player, tile);
  player.hand = player.hand.filter((t) => !isNumber(t) || key(t) !== key(tile));
  if (type === 'bu-gang') {
    const meld = player.melds.find((m) => m.type === 'peng' && key(m.tiles[0]!) === key(tile))!;
    meld.type = type;
    meld.tiles.push(tile);
    from = meld.from;
  } else {
    if (type === 'ming-gang') tiles.push(tile);
    player.melds.push({ type, tiles, from, claimed: from === undefined ? undefined : tile.id });
  }
  if (type === 'an-gang') events.push({ type, seat, tile });
  else events.push({ type, seat, fromSeat: from!, tile });
  pay(game, events, {
    type: 'score',
    reason: type + '-created',
    seat,
    payers: type === 'ming-gang' ? [from!] : seats.filter((s) => s !== seat),
    amount: type === 'bu-gang' ? 10 : 20,
  });
  draw(game, seat, true, events);
}

export function hongOffers(game: HongGame, tile: NumberTile, source: HongWindow['source']) {
  const offers: HongWindow['offers'] = {};
  for (const seat of seats) {
    if (seat === game.current) continue;
    const player = game.players[seat]!;
    const responses: ReactionResponseType[] = [];
    if (!player.passedHu && !hasRed(player.hand)) {
      const pattern = hongPattern([...player.hand, tile], player.melds.length);
      if (pattern && (source === 'bu-gang' || pattern === '七对')) responses.push('hu');
    }
    if (source === 'discard' && game.wall.length > 4) {
      const same = sameTiles(player, tile).length;
      if (same === 3 && !player.passedKongs.includes(key(tile))) responses.push('ming-gang');
      // A claim must leave a legal discard. Red centers cannot be discarded.
      if (same >= 2 && player.hand.filter(isNumber).length > 2) responses.push('peng');
    }
    if (responses.length) offers[seat] = [...responses, 'pass'];
  }
  return offers;
}

function openWindow(
  game: HongGame,
  tile: NumberTile,
  source: HongWindow['source'],
  events: HongEvent[],
) {
  const offers = hongOffers(game, tile, source);
  if (Object.keys(offers).length) game.window = { source, tile, offers };
  else if (source === 'bu-gang') kong(game, events, 'bu-gang', tile);
  else draw(game, (game.current + 1) % 4, false, events);
}

export function playHong(game: HongGame, action: GameAction): HongEvent[] {
  if (game.window || game.result) throw new Error('当前不能行牌');
  const seat = game.current;
  const player = game.players[seat]!;
  const events: HongEvent[] = [];
  if (action.type === 'DECLARE_SELF_DRAW_HU' && action.playerIndex === seat && selfWin(game)) {
    finishSelf(game, events);
    return events;
  }
  if (forcedHongWin(game)) throw new Error('本手必须胡牌');
  const options = kongOptions(game);
  if (action.type === 'DISCARD_TILE') {
    const tile = player.hand.find((t) => t.id === action.tileId);
    if (!tile || !isNumber(tile)) throw new Error('不能打出这张牌');
    player.passedKongs.push(...options.keys());
    if (selfWin(game)) player.passedHu = true;
    player.hand.splice(player.hand.indexOf(tile), 1);
    player.discards.push(tile);
    game.lastDiscard = tile;
    delete game.drawn;
    events.push({ type: 'tile-discarded', seat, tile });
    openWindow(game, tile, 'discard', events);
    return events;
  }
  if (
    (action.type !== 'DECLARE_AN_GANG' && action.type !== 'DECLARE_BU_GANG') ||
    action.playerIndex !== seat
  )
    throw new Error('行牌动作无效');
  const face =
    action.type === 'DECLARE_BU_GANG'
      ? action.meldId
      : action.tileFace.category === 'number'
        ? action.tileFace.suit + '-' + action.tileFace.rank
        : '';
  if (options.get(face)?.type !== action.type) throw new Error('不能杠这张牌');
  const tile = player.hand.filter(isNumber).find((t) => key(t) === face)!;
  if (action.type === 'DECLARE_AN_GANG') kong(game, events, 'an-gang', tile);
  else openWindow(game, tile, 'bu-gang', events);
  return events;
}

// Resolve the complete response window in one transition, independent of arrival order.
export function resolveHong(game: HongGame, replies: Record<string, string>): HongEvent[] {
  const window = game.window;
  if (!window) throw new Error('响应已结束');
  const { offers, tile, source } = window;
  const responders = seats.filter((s) => offers[s]);
  if (responders.some((s) => !offers[s]!.some((r) => r === replies[s])))
    throw new Error('响应不完整或无效');
  const events: HongEvent[] = [];
  const from = game.current;
  delete game.window;
  const winners = responders.filter((s) => replies[s] === 'hu');
  if (winners.length) {
    const summary = source === 'discard' ? '点炮胡' : '抢补杠胡';
    for (const seat of winners)
      pay(game, events, {
        type: 'score',
        seat,
        reason: source === 'discard' ? '硬七对接铳' : summary,
        amount: 80,
        payers: [from],
        win: tile,
      });
    game.result = { winners, from, summary, dealer: winners.length === 1 ? winners[0]! : from };
    return events;
  }
  for (const seat of responders) {
    const player = game.players[seat]!;
    if (offers[seat]!.includes('hu')) player.passedHu = true;
    if (offers[seat]!.includes('ming-gang') && replies[seat] !== 'ming-gang')
      player.passedKongs.push(key(tile));
  }
  if (source === 'bu-gang') {
    kong(game, events, 'bu-gang', tile);
    return events;
  }
  const claim =
    responders.find((s) => replies[s] === 'ming-gang') ??
    responders.find((s) => replies[s] === 'peng');
  if (claim === undefined) {
    draw(game, (from + 1) % 4, false, events);
    return events;
  }
  game.current = claim;
  game.players[from]!.discards.pop();
  delete game.lastDiscard;
  if (replies[claim] === 'ming-gang') kong(game, events, 'ming-gang', tile, from);
  else {
    const player = game.players[claim]!;
    const pair = sameTiles(player, tile).slice(0, 2);
    player.hand = player.hand.filter((t) => !isNumber(t) || !pair.includes(t));
    player.melds.push({ type: 'peng', tiles: [...pair, tile], from, claimed: tile.id });
    game.source = 'peng';
    events.push({ type: 'peng', seat: claim, fromSeat: from, tile });
  }
  return events;
}

export function hongBotAction(hand: HongTile[], actions: GameAction[]) {
  const priority = actions.find((a) => a.type !== 'DISCARD_TILE');
  if (priority) return priority;
  // Keep pairs and connected tiles. Only the acting seat's own hand is used.
  const strength = (tile: NumberTile) =>
    hand.filter(isNumber).reduce((sum, other) => {
      if (tile.suit !== other.suit) return sum;
      const distance = Math.abs(tile.rank - other.rank);
      return sum + ([5, 2, 1][distance] ?? 0);
    }, 0);
  const discard = hand.filter(isNumber).sort((a, b) => strength(a) - strength(b))[0]!;
  return actions.find((a) => a.type === 'DISCARD_TILE' && a.tileId === discard.id)!;
}
