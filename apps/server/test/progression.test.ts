import { describe, expect, it } from 'vitest';
import { createGame, createNanjingMahjongDeck } from '@nanjing-mahjong/game-core';
import type { TileId, OrdinaryHandTile, FlowerTile } from '@nanjing-mahjong/game-core';
import {
  newRoom,
  manageRoomBots,
  isHuman,
  restoreRoomRules,
  startWhenReady,
  start,
  apply,
  advance,
  tickBots,
  confirmNextHand,
  nextHand,
  choices,
  view,
} from '../src/table.js';
const deck = createNanjingMahjongDeck();
const tile = (id: TileId) => deck.find((t) => t.id === id) as OrdinaryHandTile;
function soloRoom() {
  const online = new Set(['human']);
  const room = newRoom('human', '房主');
  expect(manageRoomBots(room, 'room:fill-bots', { commandId: 'fill' }, 0, online)).toBeUndefined();
  const host = room.members[0]!;
  if (!isHuman(host)) throw new Error('missing human host');
  host.ready = true;
  expect(startWhenReady(room, online)).toBe(true);
  return room;
}
describe('complete match progression', () => {
  it.each([false, true])(
    'uses visible live waits, with a legal fallback on evaluation failure (%s)',
    (broken) => {
      const room = soloRoom();
      const game = createGame({ dealerIndex: 1 });
      game.phase = 'playing';
      game.turnStage = 'waiting-for-discard';
      game.pendingAction = { type: 'discard', playerIndex: 1, seat: 'south' };
      // The first entity is the fallback. West has no unseen copies left.
      const ids: TileId[] = [
        'wind-east-1',
        'wind-west-1',
        'wan-1-1',
        'wan-2-1',
        'wan-3-1',
        'wan-4-1',
        'wan-5-1',
        'wan-6-1',
        'tiao-1-1',
        'tiao-2-1',
        'tiao-3-1',
        'tong-1-1',
        'tong-2-1',
        'tong-3-1',
      ];
      game.players[1] = { ...game.players[1]!, hand: (broken ? ids.slice(0, 2) : ids).map(tile) };
      game.players[2] = {
        ...game.players[2]!,
        discardPile: [tile('wind-west-2'), tile('wind-west-3'), tile('wind-west-4')].map(
          (tile) => ({ tile }),
        ),
      };
      room.match = { ...room.match!, currentHand: game };
      room.practiceTurnAt = 1900;
      advance(room, 1900);
      expect(room.match.currentHand.players[1]!.discardPile[0]!.tile.id).toBe(
        broken ? 'wind-east-1' : 'wind-west-1',
      );
    },
  );
  it('publishes one bot discard per 900 ms and waits while the owner is away', () => {
    let room = soloRoom();
    room.match = {
      ...room.match!,
      currentHand: {
        ...createGame({ dealerIndex: 1 }),
        phase: 'playing',
        turnStage: 'waiting-for-discard',
        pendingAction: { type: 'discard', playerIndex: 1, seat: 'south' },
        wall: [tile('tong-9-4'), tile('tiao-9-4'), tile('wan-9-4')],
      },
    };
    room.match!.currentHand.players[1] = {
      ...room.match!.currentHand.players[1]!,
      hand: [tile('wan-1-1')],
    };
    delete room.practiceTurnAt;
    const online = new Set(['human']);
    const discards = () =>
      room.match!.currentHand.players.reduce(
        (count, player) => count + player.discardPile.length,
        0,
      );
    expect(tickBots(room, online, 1000)).toBe(true);
    expect(room.practiceTurnAt).toBe(1900);
    room = restoreRoomRules(JSON.parse(JSON.stringify({ ...room, practice: true })));
    expect(room).not.toHaveProperty('practice');
    expect(room.practiceTurnAt).toBe(1900);
    expect(tickBots(room, online, 1899)).toBe(false);
    expect(tickBots(room, new Set(), 1900)).toBe(false);
    expect(discards()).toBe(0);
    expect(tickBots(room, online, 1900)).toBe(true);
    expect(discards()).toBe(1);
    expect(room.practiceTurnAt).toBe(2800);
    expect(tickBots(room, online, 2799)).toBe(false);
    expect(tickBots(room, online, 2800)).toBe(true);
    expect(discards()).toBe(2);
  });

  it('finishes a full four-seat room match with only the human making external decisions', () => {
    const room = soloRoom();
    const online = new Set(['human']);
    const secret = 'test-secret';
    const reviews = new Set<number>();
    for (let step = 0; step < 8000 && room.status === 'playing'; step++) {
      if (room.practiceTurnAt !== undefined) {
        tickBots(room, online, room.practiceTurnAt);
        continue;
      }
      const state = view(room, 'human', online, secret);
      expect(state.paused).toBe(false);
      if (state.result) {
        expect(state.nextHandReady).toEqual([1, 2, 3]);
        reviews.add(state.hand);
        confirmNextHand(room, 0, state.nextHandToken, online, secret);
        continue;
      }
      const offered = choices(room, 0, secret);
      const choice = offered.find((item) => item.view.kind === 'hu') ?? offered[0];
      expect(choice, `solo hand ${state.hand}, ${state.phase}`).toBeDefined();
      if (choice!.action.type === 'SUBMIT_REACTION') {
        room.reactions['0'] = choice!.action.responseType;
      } else {
        apply(room, choice!.action);
        room.epoch++;
      }
      advance(room);
    }
    expect(room.status).toBe('completed');
    expect(room.match!.effectiveDealerTurn).toBe(16);
    expect(room.match!.completedHands.length).toBeGreaterThanOrEqual(16);
    expect(reviews.size).toBe(room.match!.completedHands.length - 1);
    expect(room.match!.cumulativeScores.reduce((sum, score) => sum + score, 0)).toBe(4000);
  });

  it('resolves sixteen hands through legal discard/reaction actions and ends automatically', () => {
    const room = newRoom('one', '玩家');
    start(room);
    const firstDealer = room.match!.dealerIndex;
    for (let turn = 1; turn <= 16; turn++) {
      const dealer = room.match!.dealerIndex,
        winner = (dealer + 1) % 4;
      const base = createGame({ dealerIndex: dealer });
      const hand = [
        'wan-1-1',
        'wan-2-1',
        'wan-3-1',
        'wan-4-1',
        'wan-5-1',
        'wan-6-1',
        'tiao-1-1',
        'tiao-2-1',
        'tiao-3-1',
        'tong-1-1',
        'tong-2-1',
        'tong-3-1',
        'wind-east-1',
      ] as TileId[];
      room.match = {
        ...room.match!,
        currentHand: {
          ...base,
          phase: 'playing',
          turnStage: 'waiting-for-discard',
          currentPlayerIndex: dealer,
          pendingAction: { type: 'discard', playerIndex: dealer, seat: base.players[dealer]!.seat },
          players: base.players.map((p, i) => ({
            ...p,
            hand: i === dealer ? [tile('wind-east-2')] : i === winner ? hand.map(tile) : [],
            flowers:
              i === winner ? [deck.find((t) => t.id === 'flower-red-center-1') as FlowerTile] : [],
          })),
          wall: [tile('tong-9-4')],
        },
      };
      apply(room, { type: 'DISCARD_TILE', tileId: 'wind-east-2' });
      room.epoch++;
      advance(room);
      const hu = choices(room, winner, 'test').find(
        (c) => c.action.type === 'SUBMIT_REACTION' && c.action.responseType === 'hu',
      );
      expect(hu).toBeDefined();
      room.reactions[String(winner)] = 'hu';
      advance(room);
      expect(room.match!.currentHandStatus).toBe('completed');
      const huScore = [...room.scores]
        .reverse()
        .find((score) => score.calculation?.winner === winner);
      expect(huScore?.calculation?.formula).toBe('(10+10+2+2)×2=48');
      expect(huScore?.calculation?.terms.at(-1)?.label).toBe('独占 1 花');
      expect(room.match!.cumulativeScores.reduce((a, b) => a + b)).toBe(4000);
      if (turn < 16) {
        expect(room.status).toBe('playing');
        expect(room.remainingMs).toBe(15000);
        expect(room.match!.effectiveDealerTurn).toBe(turn + 1);
        nextHand(room);
        expect(room.match!.currentHandIndex).toBe(turn);
        expect(room.match!.currentHand.handProgressFacts.packageSettlementCount).toBe(0);
      }
    }
    expect(room.status).toBe('completed');
    expect(room.remainingMs).toBe(null);
    expect(room.match!.completedHands).toHaveLength(16);
    expect(room.match!.dealerIndex).toBe(firstDealer);
  });
  it('shuffles every newly started hand without dropping or duplicating tiles', () => {
    const first = newRoom('a', '甲'),
      second = newRoom('b', '乙');
    start(first);
    start(second);
    const game = first.match!.currentHand;
    const ids = [...game.wall, ...game.players.flatMap((p) => [...p.hand, ...p.flowers])].map(
      (t) => t.id,
    );
    expect(ids).toHaveLength(144);
    expect(new Set(ids).size).toBe(144);
    expect(game.wall.map((t) => t.id)).not.toEqual(second.match!.currentHand.wall.map((t) => t.id));
  });
});
