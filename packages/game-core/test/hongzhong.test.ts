import { describe, expect, it } from 'vitest';
import {
  forcedHongWin,
  hongDeck,
  hongPattern,
  hongPayment,
  dealHong,
  hongActions,
  playHong,
  resolveHong,
} from '../src/rules/hongzhong.js';

const deck = hongDeck();
function tiles(faces: string) {
  const pool = deck.slice();
  return [...faces].map((face) => {
    const index = pool.findIndex((tile) =>
      tile.category === 'number'
        ? tile.suit === 'wan' && tile.rank === Number(face)
        : face === '中',
    );
    if (index < 0) throw new Error(faces);
    return pool.splice(index, 1)[0]!;
  });
}

describe('红中麻将', () => {
  it('deals 112 distinct tiles, keeping wildcards in hand', () => {
    expect(new Set(deck.map((t) => t.id)).size).toBe(112);
    const game = dealHong(deck, 2);
    expect(game.players.map((p) => p.hand.length)).toEqual([13, 13, 14, 13]);
    expect(game.wall).toHaveLength(59);
    expect(deck).toHaveLength(112);
  });
  it.each([
    ['11223344556677', '七对'],
    ['11112233445566', '七对'],
    ['112233445566中中', '七对'],
    ['1234567891112中', '普通胡'],
    ['12345678912中55', '普通胡'],
    ['123456789中中中55', '普通胡'],
    ['12345678911246', null],
    ['12345678912中中中', '普通胡'],
  ])('evaluates %s', (hand, pattern) => expect(hongPattern(tiles(hand), 0)).toBe(pattern));
  it('keeps suit boundaries and counts exposed sets', () => {
    expect(hongPattern(tiles('89中55'), 3)).toBe('普通胡');
    expect(hongPattern(tiles('89中55'), 2)).toBeNull();
    const mixed = deck.filter(
      (t) => t.category === 'number' && t.suit === 'tong' && t.rank === 1,
    )[0]!;
    expect(hongPattern([...tiles('8955'), mixed], 3)).toBeNull();
  });
  it.each([
    ['2346', 10],
    ['23467', 10],
    ['234678', 70],
    ['159中', 50],
    ['115599', 70],
    ['1234', 20],
  ])('scores %s', (codes, payment) => {
    expect(hongPayment(tiles(codes))).toBe(payment);
  });
  it('suppresses red discards and locks declined kongs', () => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles('1111234567892中');
    game.drawn = game.players[0]!.hand.at(-1);
    game.source = 'wall';
    const actions = hongActions(game, 0);
    expect(actions.some((a) => a.type === 'DECLARE_AN_GANG')).toBe(true);
    expect(actions.some((a) => a.type === 'DISCARD_TILE' && a.tileId === game.drawn!.id)).toBe(
      false,
    );
    expect(() => playHong(game, { type: 'DISCARD_TILE', tileId: game.drawn!.id })).toThrow();
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand[4]!.id });
    expect(game.players[0]!.passedKongs).toContain('wan-1');
  });
  it('takes the tail after a kong and grabs six from the head exactly once', () => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles('1111234567892中');
    game.source = 'wall';
    game.wall = tiles('234678935');
    const events = playHong(game, {
      type: 'DECLARE_AN_GANG',
      playerIndex: 0,
      tileFace: { category: 'number', suit: 'wan', rank: 1 },
    });
    expect(events.some((e) => e.type === 'an-gang')).toBe(true);
    expect(game.drawn).toMatchObject({ rank: 5 });
    expect(game.scores).toEqual([1060, 980, 980, 980]);
    const win = playHong(game, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
    expect(win.find((e) => e.type === 'score')?.codes).toHaveLength(6);
    expect(game.wall).toHaveLength(2);
    expect(game.scores).toEqual([1270, 910, 910, 910]);
  });
  it.each([
    ['1234567891112中', '234679', '自摸', 4, 10],
    ['12345678911122', '23467', '自摸', 5, 10],
    ['12345678911122', '2346789', '自摸', 6, 70],
    ['1122334455667中', '234679', '七对', 6, 20],
    ['11223344556677', '234679', '硬七对', 0, 80],
    ['1234567891112中', '', '海底捞月', 0, 80],
  ] as const)('settles %s with wall %s', (hand, wall, reason, count, amount) => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles(hand);
    game.drawn = game.players[0]!.hand.at(-1);
    game.source = 'wall';
    game.wall = tiles(wall);
    const [score] = playHong(game, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
    expect(score).toMatchObject({ reason, amount, codes: tiles(wall).slice(0, count) });
    expect(game.scores[0]).toBe(1000 + amount * 3);
  });
  it.each(['12345678911122', '1234567891中中中中'])(
    'pays heaven on the dealer opening %s',
    (hand) => {
      const game = dealHong(deck, 0);
      game.players[0]!.hand = tiles(hand);
      game.drawn = game.players[0]!.hand.at(-1);
      expect(playHong(game, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 })[0]).toMatchObject({
        reason: '天胡',
        amount: 80,
        codes: [],
      });
    },
  );
  it('waits until the first draw to settle four reds for a non-dealer', () => {
    const game = dealHong(deck, 0);
    game.players[1]!.hand = tiles('123456789中中中中');
    game.wall = tiles('2389');
    expect(forcedHongWin(game)).toBe(false);
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand[0]!.id });
    expect(forcedHongWin(game)).toBe(true);
    expect(hongActions(game, 1)).toEqual([{ type: 'DECLARE_SELF_DRAW_HU', playerIndex: 1 }]);
    expect(playHong(game, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 1 })[0]).toMatchObject({
      reason: '四红中',
      amount: 80,
      codes: [],
    });
  });
  it('forces a win when the kong replacement is the fourth red, keeping the kong payment', () => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles('11112345678中中中');
    game.source = 'wall';
    game.wall = tiles('234678中');
    playHong(game, {
      type: 'DECLARE_AN_GANG',
      playerIndex: 0,
      tileFace: { category: 'number', suit: 'wan', rank: 1 },
    });
    expect(forcedHongWin(game)).toBe(true);
    const [win] = playHong(game, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
    expect(win).toMatchObject({ reason: '四红中', amount: 80, codes: [] });
    expect(game.scores).toEqual([1300, 900, 900, 900]);
    expect(game.wall).toHaveLength(6);
  });
  it('prevents upgrading a peng after declining the claimed kong', () => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles('12346789123465');
    game.players[1]!.hand = tiles('5551234678912');
    game.wall = tiles('12349');
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand.at(-1)!.id });
    expect(game.window?.offers[1]).toContain('ming-gang');
    resolveHong(game, { 1: 'peng' });
    expect(game.players[1]!.passedKongs).toContain('wan-5');
    expect(() =>
      playHong(game, { type: 'DECLARE_BU_GANG', playerIndex: 1, meldId: 'wan-5' }),
    ).toThrow();
    expect(game.scores).toEqual([1000, 1000, 1000, 1000]);
  });
  function offerKong() {
    const game = dealHong(deck, 0);
    const fives = tiles('5555').filter((t) => t.category === 'number');
    game.players[0]!.melds = [
      { type: 'peng', tiles: fives.slice(0, 3), from: 3, claimed: fives[0]!.id },
    ];
    game.players[0]!.hand = [...tiles('1122334466'), fives[3]!];
    game.drawn = fives[3];
    game.source = 'wall';
    game.players[1]!.hand = tiles('1236789991146');
    game.players[2]!.hand = tiles('1236789992246');
    game.players[3]!.hand = tiles('1236789992中46');
    game.wall = tiles('789123');
    return game;
  }
  it('makes the sole robbing player the next dealer', () => {
    const game = offerKong();
    playHong(game, { type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'wan-5' });
    resolveHong(game, { 1: 'pass', 2: 'hu' });
    expect(game.result).toMatchObject({ dealer: 2, from: 0, winners: [2] });
    expect(game.scores).toEqual([920, 1000, 1080, 1000]);
  });
  it('resolves simultaneous robbing before charging for the added kong', () => {
    const game = offerKong();
    playHong(game, { type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'wan-5' });
    expect(game.window?.offers).toEqual({ 1: ['hu', 'pass'], 2: ['hu', 'pass'] });
    expect(() => resolveHong(game, { 1: 'hu' })).toThrow();
    resolveHong(game, { 2: 'hu', 1: 'hu' });
    expect(game.scores).toEqual([840, 1080, 1080, 1000]);
    expect(game.result).toMatchObject({ winners: [1, 2], dealer: 0, summary: '抢补杠胡' });
    expect(game.players[0]!.melds[0]!.type).toBe('peng');
    expect(game.wall).toHaveLength(6);
  });
  it('settles an unchallenged added kong, then clears passed hu only for the drawing seat', () => {
    const game = offerKong();
    playHong(game, { type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'wan-5' });
    resolveHong(game, { 1: 'pass', 2: 'pass' });
    expect(game.scores).toEqual([1030, 990, 990, 990]);
    expect(game.drawn).toMatchObject({ rank: 3 });
    expect(game.players[1]!.passedHu).toBe(true);
    playHong(game, { type: 'DISCARD_TILE', tileId: game.drawn!.id });
    expect(game.players[1]!.passedHu).toBe(false);
    expect(game.players[2]!.passedHu).toBe(true);
  });
  it('charges only the discarder for a claimed kong and draws from the tail', () => {
    const game = dealHong(deck, 0);
    game.players[0]!.hand = tiles('12345678911235');
    game.players[1]!.hand = tiles('5551234678912');
    game.wall = tiles('12349');
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand.at(-1)!.id });
    resolveHong(game, { 1: 'ming-gang' });
    expect(game.scores).toEqual([980, 1020, 1000, 1000]);
    expect(game.drawn).toMatchObject({ rank: 9 });
    expect(game.players[0]!.discards).toHaveLength(0);
  });
  it('stops claims at four tiles and keeps the dealer on an unclaimed last discard', () => {
    const game = dealHong(deck, 0);
    game.wall = tiles('1234');
    game.players[1]!.hand = tiles('1112345678923');
    expect(hongActions(game, 0).some((a) => a.type === 'DECLARE_AN_GANG')).toBe(false);
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand[0]!.id });
    expect(game.window).toBeUndefined();
    expect(game.current).toBe(1);
    game.wall = [];
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[1]!.hand[0]!.id });
    expect(game.result).toMatchObject({ summary: '流局', dealer: 0 });
    expect(game.scores).toEqual([1000, 1000, 1000, 1000]);
  });
  it('allows simultaneous hard pairs on the final discard', () => {
    const game = dealHong(deck, 0);
    game.wall = [];
    game.players[0]!.hand = tiles('12345678912345');
    game.players[1]!.hand = tiles('1122334466775');
    game.players[2]!.hand = tiles('1122334466775');
    playHong(game, { type: 'DISCARD_TILE', tileId: game.players[0]!.hand.at(-1)!.id });
    expect(game.window?.offers[1]).toEqual(['hu', 'pass']);
    resolveHong(game, { 1: 'hu', 2: 'hu' });
    expect(game.result?.winners).toEqual([1, 2]);
    expect(game.scores).toEqual([840, 1080, 1080, 1000]);
    expect(game.result?.dealer).toBe(0);
  });
});
