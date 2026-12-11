import { describe, expect, it, vi } from 'vitest';
import type * as crypto from 'node:crypto';
import {
  decideBot,
  decideDiscardTurn,
  getRoomBot,
  practiceStrategy,
} from '@nanjing-mahjong/game-core';
import {
  advance,
  apply,
  choices,
  confirmNextHand,
  isHuman,
  manageRoomBots,
  startWhenReady,
  newRoom,
  rematch,
  restoreRoomRules,
  roomForSave,
  tickBots,
  view,
} from '../src/table.js';
import { eventRoom, ordinary, setEventHand } from './event-fixture.js';

const secret = 'room-test';
const shuffle = vi.hoisted(() => ({ seed: 0 }));
vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof crypto>()),
  randomInt(max: number) {
    shuffle.seed = (Math.imul(shuffle.seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((shuffle.seed / 4294967296) * max);
  },
}));

describe('mixed four-seat table', () => {
  it.each([
    [1, ['1.0.1', '1.0.1', '1.0.1']],
    [1, ['1.3.1', '1.3.1', '1.3.1']],
    [1, ['1.0.1', '1.3.1', '1.0.1']],
    [2, ['1.0.1', '1.3.1']],
    [3, ['1.3.1']],
  ] as const)(
    'finishes a whole match with %i simulated humans and versions %j',
    (humans, versions) => {
      shuffle.seed = 271828 + humans;
      let room = newRoom('p0', '房主');
      const online = new Set<string>();
      for (let seat = 0; seat < humans; seat++) {
        const session = `p${seat}`;
        online.add(session);
        room.members[seat] = { session, name: `玩家${seat}`, ready: true, joined: seat };
      }
      expect(
        manageRoomBots(room, 'room:fill-bots', { commandId: 'fill' }, 0, online),
      ).toBeUndefined();
      expect(room.status).toBe('playing');
      // The historical strategies now occur only in already-started saves.
      for (const [index, botVersion] of versions.entries()) {
        room.members[humans + index] = { botVersion };
      }
      const botSeats = Array.from({ length: 4 - humans }, (_, i) => i + humans);
      let reviews = 0;
      let restores = 0;
      for (let step = 0; step < 12_000 && room.status === 'playing'; step++) {
        if (room.practiceTurnAt !== undefined) {
          if (restores === 0) {
            room = restoreRoomRules(JSON.parse(JSON.stringify(roomForSave(room))));
            restores++;
          }
          const due = room.practiceTurnAt!;
          expect(tickBots(room, online, due - 1)).toBe(false);
          expect(tickBots(room, online, due)).toBe(true);
          continue;
        }
        const game = room.match!.currentHand;
        if (game.result) {
          const state = view(room, 'p0', online, secret);
          expect(state.paused).toBe(false);
          expect(state.nextHandReady).toEqual(botSeats);
          expect(state.players.reduce((score, player) => score + player!.score, 0)).toBe(4000);
          expect(
            state.players
              .slice(humans)
              .every((player, index) => player?.botVersion === versions[index] && !player?.hand),
          ).toBe(true);
          for (let seat = 0; seat < humans; seat++) {
            expect(room.match!.currentHandIndex).toBe(state.hand - 1);
            confirmNextHand(room, seat, state.nextHandToken, online, secret);
          }
          reviews++;
          continue;
        }
        let acted = false;
        for (let seat = 0; seat < humans; seat++) {
          const offered = choices(room, seat, secret);
          const best = ['hu', 'ming-gang', 'peng'].find((kind) =>
            offered.some((candidate) => candidate.view.kind === kind),
          );
          const turn =
            offered[0]?.action.type === 'DISCARD_TILE' && best === undefined
              ? decideDiscardTurn(game).action
              : undefined;
          const choice =
            offered.find(
              ({ view }) =>
                view.kind === best ||
                (turn?.type === 'DISCARD_TILE' && view.tileId === turn.tileId),
            ) ?? offered[0];
          if (!choice) continue;
          if (choice.action.type === 'SUBMIT_REACTION')
            room.reactions[String(seat)] = choice.action.responseType;
          else {
            apply(room, choice.action);
            room.epoch++;
          }
          advance(room);
          acted = true;
          break;
        }
        expect(acted, `手 ${room.match!.currentHandIndex + 1}, ${game.turnStage}`).toBe(true);
      }
      expect(restores).toBe(1);
      expect(
        room.status,
        `after ${reviews} hands, dealer turn ${room.match!.effectiveDealerTurn}`,
      ).toBe('completed');
      expect(room.match!.effectiveDealerTurn).toBe(16);
      expect(reviews).toBe(room.match!.completedHands.length - 1);
      expect(room.match!.cumulativeScores.reduce((sum, score) => sum + score, 0)).toBe(4000);
      expect(
        room.scores.every(({ transfers }) => transfers.every(({ from, to }) => from !== to)),
      ).toBe(true);
      const ids = room.tableEvents.map(({ id }) => id);
      expect(new Set(ids).size).toBe(ids.length);
      const members = structuredClone(room.members);
      rematch(room);
      expect(room).toMatchObject({ status: 'waiting', scores: [], ruleSetId: 'nanjing-open' });
      expect(room.practiceTurnAt).toBeUndefined();
      expect(room.members).toEqual(
        members.map((member) => (isHuman(member) ? { ...member, ready: false } : member)),
      );
    },
    120_000,
  );

  it.each([
    ['peng', ['wan-1-2', 'wan-1-3']],
    ['ming-gang', ['wan-1-2', 'wan-1-3', 'wan-1-4']],
    ['pass', ['wan-2-2']],
  ] as const)(
    'records the bot response %s while waiting for the human reaction',
    (reaction, hand) => {
      const room = eventRoom({ wall: ['tong-9-4', 'tiao-9-4'].map(ordinary) });
      room.members[1] = { botVersion: '1.0.1' };
      setEventHand(room, 0, [ordinary('wan-1-1')]);
      setEventHand(room, 1, hand.map(ordinary));
      // Give the human a competing response whenever physical copies permit it.
      if (reaction === 'pass') setEventHand(room, 2, ['wan-1-3', 'wan-1-4'].map(ordinary));
      apply(room, { type: 'DISCARD_TILE', tileId: 'wan-1-1' });
      advance(room, 1000);
      if (reaction === 'pass') {
        expect(room.reactions['1']).toBe('pass');
        expect(choices(room, 2, secret).map((option) => option.view.kind)).toContain('peng');
        room.reactions['2'] = 'peng';
        advance(room, 1000);
      }
      expect(room.tableEvents).toContainEqual(
        expect.objectContaining({
          type: reaction === 'pass' ? 'peng' : reaction,
          seat: reaction === 'pass' ? 2 : 1,
        }),
      );
      if (reaction !== 'pass') expect(room.practiceTurnAt).toBe(1900);
    },
  );

  it('resolves a bot Hu and competing human Peng once through the same response window', () => {
    const room = eventRoom({ wall: ['tong-9-4', 'tiao-9-4'].map(ordinary) });
    room.members[1] = { botVersion: '1.0.1' };
    setEventHand(room, 0, [ordinary('wind-east-1')]);
    setEventHand(
      room,
      1,
      [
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
        'wind-east-2',
      ].map(ordinary),
    );
    setEventHand(room, 2, ['wind-east-3', 'wind-east-4'].map(ordinary));
    apply(room, { type: 'DISCARD_TILE', tileId: 'wind-east-1' });
    advance(room, 1000);
    expect(room.reactions['1']).toBe('hu');
    expect(choices(room, 2, secret).map((choice) => choice.view.kind)).toContain('peng');
    expect(view(room, 'p2', new Set(['p0', 'p2', 'p3']), secret)).not.toHaveProperty('reactions');
    room.reactions['2'] = 'peng';
    advance(room, 1000);
    advance(room, 1000);
    expect(room.tableEvents.filter(({ type }) => type === 'hu')).toHaveLength(1);
    expect(room.tableEvents.filter(({ type }) => type === 'peng')).toHaveLength(0);
    expect(room.scores.filter(({ winningHand }) => winningHand)).toHaveLength(1);
    expect(room.nextHandReady).toEqual([1]);
    expect(room.remainingMs).toBe(15_000);
  });

  it.each([false, true])('restores old practice slots (saved versions: %s)', (versioned) => {
    const room = newRoom('p0', '房主');
    const online = new Set(['p0']);
    expect(
      manageRoomBots(room, 'room:fill-bots', { commandId: 'fill' }, 0, online),
    ).toBeUndefined();
    const host = room.members[0]!;
    if (!isHuman(host)) throw new Error('missing human host');
    host.ready = true;
    expect(startWhenReady(room, online)).toBe(true);
    for (let seat = 1; seat < 4; seat++) room.members[seat] = { botVersion: '1.0.1' };
    const old = { ...JSON.parse(JSON.stringify(room)), practice: true };
    if (!versioned)
      old.members = [
        old.members[0],
        ...[1, 2, 3].map((seat) => ({
          session: `practice-bot-${seat}`,
          name: `人机 ${seat}`,
          joined: seat,
          ready: true,
        })),
      ];
    const restored = restoreRoomRules(old);
    expect(restored).toEqual(JSON.parse(JSON.stringify(room)));
    expect(roomForSave(restored)).not.toHaveProperty('practice');
    expect(view(restored, 'p0', online, secret)).not.toHaveProperty('practice');
    expect(
      view(restored, 'p0', online, secret)
        .players.slice(1)
        .map((p) => p?.botVersion),
    ).toEqual(['1.0.1', '1.0.1', '1.0.1']);
    const legacyBot = getRoomBot('1.0.1');
    if (!legacyBot || !('strategy' in legacyBot)) throw new Error('Missing default bot');
    const publicStrategy = legacyBot.strategy;
    expect(publicStrategy).toBe(practiceStrategy);
    expect(getRoomBot('1.0')).toBeUndefined();
    expect(getRoomBot('LegacyAI')).toBeUndefined();
    const fixture = eventRoom();
    setEventHand(
      fixture,
      0,
      [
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
        'wind-west-1',
      ].map(ordinary),
    );
    const game = fixture.match!.currentHand;
    const rng = () => 0.23;
    expect(decideDiscardTurn(game, publicStrategy, rng)).toEqual(
      decideDiscardTurn(game, practiceStrategy, rng),
    );
    const legal = {
      type: 'reaction',
      playerIndex: 2,
      responses: ['hu', 'ming-gang', 'peng', 'pass'],
    } as const;
    expect(decideBot(publicStrategy, legal, rng).action).toMatchObject({ responseType: 'hu' });
  });

  it('allows a restored format-1 four-player room to add its first bot', () => {
    const old = newRoom('p0', '房主');
    old.format = 1;
    delete old.ruleSetId;
    const room = restoreRoomRules(old);
    expect(
      manageRoomBots(room, 'room:add-bot', { commandId: 'add', seat: 1 }, 0, new Set(['p0'])),
    ).toBeUndefined();
    expect(roomForSave(room)).toMatchObject({ format: 2, ruleSetId: 'nanjing-open' });
  });
});
