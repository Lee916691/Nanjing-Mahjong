import { describe, expect, it } from 'vitest';
import {
  dealHong,
  hongActions,
  hongDeck,
  hongPattern,
  playHong,
  resolveHong,
} from '../src/rules/hongzhong.js';
import {
  decideHongYuque,
  hongCounts,
  hongShape,
  hongWaits,
  observeHong,
} from '../src/ai/hongzhong-yuque.js';
import { faceIndex } from '../src/ai/shanten.js';
import type { HongTile } from '../src/rules/hongzhong.js';

function tiles(wan: string, tiao = '', tong = '', reds = 0) {
  const deck = hongDeck();
  return [wan, tiao, tong, '中'.repeat(reds)].flatMap((ranks, suit) =>
    [...ranks].map((rank) => {
      const index = deck.findIndex((tile) =>
        tile.category === 'number'
          ? tile.suit === ['wan', 'tiao', 'tong'][suit] && tile.rank === Number(rank)
          : rank === '中',
      );
      if (index < 0) throw new Error('Invalid tile fixture');
      return deck.splice(index, 1)[0]!;
    }),
  );
}

function turn(hand: HongTile[]) {
  const game = dealHong(hongDeck(), 0);
  game.players[0]!.hand = hand;
  game.drawn = hand.at(-1);
  game.source = 'wall';
  return game;
}

function offered(hand: HongTile[]) {
  const game = turn(tiles('123456789', '1234', '8'));
  game.players[1]!.hand = hand;
  for (const seat of [2, 3]) game.players[seat]!.hand = tiles('123456789', '1234');
  playHong(game, { type: 'DISCARD_TILE', tileId: game.drawn!.id });
  return game;
}

describe('红中听牌提示', () => {
  it('shows every unseen number when a non-dealer starts with all four reds', () => {
    const game = dealHong(hongDeck(), 0);
    game.players[1]!.hand = tiles('147', '147', '147', 4);
    const waits = hongWaits(game, 1).waits;
    expect(waits).toHaveLength(27);
    expect(waits.every((tile) => tile.category === 'number')).toBe(true);
  });

  it('previews only legal cuts and counts the discarded tile as seen', () => {
    const game = turn(tiles('123456', '234', '55899'));
    const seen = tiles('', '', '777788').filter((t) => t.category === 'number');
    game.players[2]!.melds = [{ type: 'peng', tiles: seen.slice(0, 3) }];
    game.players[1]!.discards = seen.slice(3);
    const before = structuredClone(game);
    const preview = hongWaits(game, 0);
    const discard = game.drawn!;
    expect(preview.afterDiscard.get(discard.id)).toEqual(tiles('', '', '', 1));
    expect(game).toEqual(before);
    playHong(game, { type: 'DISCARD_TILE', tileId: discard.id });
    game.wall.reverse();
    game.players[2]!.hand = tiles('1122334455667');
    expect(hongWaits(game, 0).waits).toEqual(preview.afterDiscard.get(discard.id));
    game.wall = [];
    expect(hongWaits(game, 0).waits).toEqual([]);
  });

  it('recognizes the fourth red, seven pairs and open hands without offering a red discard', () => {
    const game = turn(tiles('147', '147', '14799', 3));
    const cut = game.players[0]!.hand[10]!;
    const preview = hongWaits(game, 0);
    expect(preview.afterDiscard.has(game.drawn!.id)).toBe(false);
    expect(preview.afterDiscard.get(cut.id)).toEqual(tiles('', '', '', 1));
    game.players[1]!.hand = tiles('114477', '225588', '9');
    expect(hongWaits(game, 1).waits).toEqual(tiles('', '', '9', 1));
    game.players[1]!.hand = tiles('123', '234', '5589');
    game.players[1]!.melds = [
      { type: 'peng', tiles: tiles('444').filter((t) => t.category === 'number') },
    ];
    expect(hongWaits(game, 1).waits).toEqual(tiles('', '', '7', 1));
    game.result = { winners: [], dealer: 0, from: null, summary: '流局' };
    expect(hongWaits(game, 1).waits).toEqual([]);
  });
});

describe('红中雨雀1.0.0', () => {
  it('matches the referee for every draw, including all-wild waits, quads, exposed sets and suit edges', () => {
    const faces = hongDeck().filter((t) => t.copy === 1);
    expect(faces).toHaveLength(28);
    const hands = [
      tiles('123456', '234', '5589'),
      tiles('11114477', '2255', '8'),
      tiles('11114477', '2255', '', 1),
      tiles('114477', '2255', '9', 2),
      tiles('123456', '789', '1', 3),
      tiles('147', '147', '1479', 3),
      tiles('1111', '234', '89', 1),
      tiles('123', '89', '', 2),
      tiles('1111'),
      tiles('', '', '', 1),
    ];
    for (const hand of hands) {
      const melds = (13 - hand.length) / 3;
      const counts = hongCounts(hand);
      const shape = hongShape(counts, melds);
      for (const tile of faces) {
        const i = tile.category === 'number' ? faceIndex(tile) : 27;
        if (counts[i] === 4) continue;
        const pattern = hongPattern([...hand, tile], melds);
        const fourRed = i === 27 && counts[27] === 3;
        expect(Boolean(shape.wins & (1 << i))).toBe(!!pattern || fourRed);
        expect(Boolean(shape.ron & (1 << i))).toBe(pattern === '七对' && i !== 27 && !counts[27]);
      }
    }
  });

  it('changes a closed wait when the remaining copies are visible in rivers and melds', () => {
    for (const blocked of ['3', '5']) {
      const game = turn(tiles('123456', '246', '55789'));
      const seen = tiles('', blocked.repeat(4)).filter((t) => t.category === 'number');
      game.players[2]!.melds = [{ type: 'peng', tiles: seen.slice(0, 3) }];
      game.players[1]!.discards = [seen[3]!];
      const drop = tiles('', blocked === '3' ? '2' : '6')[0]!;
      expect(decideHongYuque(game, 0)).toEqual({ type: 'DISCARD_TILE', tileId: drop.id });
    }
  });

  it('uses only the seat and visible counts, independent of score, concealed opponents and wall order', () => {
    const game = turn(tiles('123459', '139', '2267', 1));
    const before = structuredClone(game);
    const choice = decideHongYuque(game, 0);
    expect(game).toEqual(before);
    expect(hongActions(game, 0)).toContainEqual(choice);
    game.wall.reverse();
    game.players[2]!.hand = tiles('111222333', '4567');
    game.scores = [900, 1100, 800, 1200];
    expect(observeHong(game, 0)).toEqual(observeHong(before, 0));
    expect(decideHongYuque(game, 0)).toEqual(choice);
  });

  it('keeps the isolated middle tile on otherwise equivalent single waits', () => {
    const game = turn(tiles('5', '1239', '111444777'));
    expect(decideHongYuque(game, 0)).toEqual({
      type: 'DISCARD_TILE',
      tileId: tiles('', '9')[0]!.id,
    });
  });

  it('claims a pair that speeds up tenpai and cuts the isolated tile after the peng', () => {
    const game = offered(tiles('123456', '349', '1188'));
    expect(decideHongYuque(game, 1)).toMatchObject({ responseType: 'peng' });
    const known = observeHong(game, 1).stock;
    resolveHong(game, { 1: 'peng' });
    expect(observeHong(game, 1).stock).toEqual(known);
    expect(decideHongYuque(game, 1)).toEqual({
      type: 'DISCARD_TILE',
      tileId: tiles('', '9')[0]!.id,
    });
  });

  it('passes a peng that breaks a hard seven pairs wait', () => {
    const game = offered(tiles('114477', '2255', '889'));
    expect(decideHongYuque(game, 1)).toMatchObject({ responseType: 'pass' });
  });

  it('accepts any legal win immediately', () => {
    expect(decideHongYuque(turn(tiles('123456', '123', '7789', 1)), 0)).toMatchObject({
      type: 'DECLARE_SELF_DRAW_HU',
    });
    expect(decideHongYuque(offered(tiles('114477', '2255', '228')), 1)).toMatchObject({
      responseType: 'hu',
    });
  });

  it('takes a replacement draw when the concealed kong preserves the wait, and protects pairs otherwise', () => {
    expect(decideHongYuque(turn(tiles('1111456', '234', '8845')), 0)).toMatchObject({
      type: 'DECLARE_AN_GANG',
    });
    const pairs = turn(tiles('11114477', '2255', '39'));
    expect(decideHongYuque(pairs, 0)).toMatchObject({ type: 'DISCARD_TILE' });
  });

  it('uses an exposed kong only when legal and preserves a live wait', () => {
    const game = offered(tiles('123456', '34', '11888'));
    expect(decideHongYuque(game, 1)).toMatchObject({ responseType: 'ming-gang' });
    const closed = turn(tiles('1111456', '234', '8845'));
    closed.wall = closed.wall.slice(0, 4);
    expect(decideHongYuque(closed, 0)).toMatchObject({ type: 'DISCARD_TILE' });
  });

  it('adds to a peng when the fourth tile is spare, and keeps a two-sided wait otherwise', () => {
    for (const spare of [true, false]) {
      const game = turn(spare ? tiles('123456', '34', '118') : tiles('123456', '229', '78'));
      const triplet = tiles('', '', '8888')
        .filter((t) => t.category === 'number')
        .slice(1);
      game.players[0]!.melds = [{ type: 'peng', tiles: triplet, from: 1 }];
      expect(hongActions(game, 0).some((action) => action.type === 'DECLARE_BU_GANG')).toBe(true);
      expect(decideHongYuque(game, 0).type).toBe(spare ? 'DECLARE_BU_GANG' : 'DISCARD_TILE');
    }
  });
});
