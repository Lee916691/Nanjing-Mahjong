import { dealHong, hongDeck } from '@nanjing-mahjong/game-core';
import { appendTableEvents, newRoom } from '../src/table.js';

export function hongRoom(codes = '25中', hand = 1, withRed = false) {
  const room = newRoom('0', '房主', 'hongzhong');
  const online = new Set(['0', '1', '2', '3']);
  room.members = [...online].map((session) => ({
    session,
    name: '玩家' + session,
    ready: true,
    joined: 1,
  }));
  room.status = 'playing';
  const game = dealHong(hongDeck(), 0);
  room.hongzhong = game;
  appendTableEvents(room, [{ type: 'hand-started', dealer: 0, hand }]);
  const pool = hongDeck();
  const take = (digits: string, suit = 'wan') =>
    [...digits].map((digit) => {
      const i = pool.findIndex((t) =>
        t.category === 'number' ? t.suit === suit && t.rank === Number(digit) : digit === '中',
      );
      if (i < 0) throw new Error(digits);
      return pool.splice(i, 1)[0]!;
    });
  game.hand = hand;
  game.current = 0;
  game.source = 'wall';
  game.players[0]!.hand = take(withRed ? '1234567891112中' : '12345678911122');
  game.drawn = game.players[0]!.hand.at(-1);
  game.wall = take(codes);
  game.players[1]!.hand = take('1234567891112', 'tong');
  pool.sort((a, b) => Number(a.category === 'number') - Number(b.category === 'number'));
  for (const seat of [2, 3]) {
    game.players[seat]!.hand = pool.splice(0, 13);
  }
  for (const [index, tile] of pool.entries()) {
    if (tile.category === 'number') game.players[index % 4]!.discards.push(tile);
  }
  return { room, game, online };
}
