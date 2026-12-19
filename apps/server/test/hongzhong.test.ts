import { describe, expect, it } from 'vitest';
import { hongRoom } from './hongzhong-fixture.js';
import {
  advance,
  start,
  RoomModeArchiveError,
  apply,
  choices,
  confirmNextHand,
  manageRoomBots,
  newRoom,
  rematch,
  restoreRoomRules,
  roomForSave,
  tickBots,
  view,
} from '../src/table.js';

describe('红中四人房', () => {
  it('converts old balances exactly once and checks the version-specific total', () => {
    const room = newRoom('owner', '房主', 'hongzhong');
    const online = new Set(['owner']);
    manageRoomBots(room, 'room:fill-bots', { commandId: 'fill' }, 0, online);
    expect(view(room, 'owner', online, 's').players.map((p) => p?.score)).toEqual([0, 0, 0, 0]);
    start(room);
    expect(room.hongzhong!.scores).toEqual([0, 0, 0, 0]);
    room.hongzhong!.scores = [970, 1090, 970, 970];
    expect(() => restoreRoomRules(structuredClone(room))).toThrow(RoomModeArchiveError);
    room.rules = 'HZ1';
    const restored = restoreRoomRules(room);
    expect(restored.rules).toBe('HZ2');
    expect(restoreRoomRules(restored).hongzhong!.scores).toEqual([-30, 90, -30, -30]);
    rematch(room);
    start(room);
    expect(room.hongzhong!.scores).toEqual([0, 0, 0, 0]);
  });

  it('keeps waits private and shows every seat the same ordered hits', () => {
    const { room, game, online } = hongRoom();
    const state = (session: string) => view(room, session, online, 's');
    expect(
      state('0').actions.choices.find((c) => c.tileId === game.drawn!.id)?.waits,
    ).toContainEqual({ family: 'wan', label: '2万' });
    expect(state('0').players[1]).not.toHaveProperty('waits');
    expect(state('1').players[1]?.waits?.length).toBeGreaterThan(0);
    expect(state('1').actions.choices).toEqual([]);
    apply(room, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
    for (const seat of online) {
      const snapshot = state(seat);
      expect(snapshot.players.some((p) => p?.waits)).toBe(false);
      expect(snapshot.scores.at(-1)?.codes).toEqual([
        { family: 'wan', label: '2万', hit: false },
        { family: 'wan', label: '5万', hit: true },
        { family: 'flower', label: '中', hit: true },
      ]);
    }
  });
  it('separates strategy versions and upgrades an old red room at the next match', () => {
    const online = new Set(['owner']);
    const room = newRoom('owner', '房主', 'hongzhong');
    const option = { name: '红中雨雀1.0.0', version: '1.0.0' };
    expect(view(room, 'owner', online, 'secret').botOptions).toEqual([option]);
    const add = { commandId: 'add-bot-1', seat: 1, botVersion: '1.0.0' };
    expect(manageRoomBots(newRoom('owner', '房主'), 'room:add-bot', add, 0, online)?.code).toBe(
      'BAD_REQUEST',
    );
    expect(
      manageRoomBots(room, 'room:add-bot', { ...add, botVersion: '2.0' }, 0, online)?.code,
    ).toBe('BAD_REQUEST');
    expect(manageRoomBots(room, 'room:add-bot', add, 0, online)).toBeUndefined();
    manageRoomBots(room, 'room:fill-bots', { commandId: 'fill-bots' }, 0, online);
    start(room);
    for (const seat of [1, 2, 3]) room.members[seat] = { botVersion: '2.0' };
    const old = restoreRoomRules(structuredClone(room));
    expect(old.members[1]?.botVersion).toBe('2.0');
    rematch(old);
    expect(view(old, 'owner', online, 'secret').players[1]?.name).toBe(option.name);
    const waiting = structuredClone(old);
    waiting.members[1] = { botVersion: '2.0' };
    expect(restoreRoomRules(waiting).members[1]?.botVersion).toBe(option.version);
    start(old);
    expect(old.members.slice(1).map((m) => m?.botVersion)).toEqual(['1.0.0', '1.0.0', '1.0.0']);
    expect(view(old, 'owner', online, 'secret').players[1]?.name).toBe(option.name);
    old.members[2] = { botVersion: '1.5' };
    expect(() => restoreRoomRules(old)).toThrow(RoomModeArchiveError);
  });
  it('rejects mismatched draw, response, and tile archives', () => {
    const room = newRoom('owner', '房主', 'hongzhong');
    room.members = [0, 1, 2, 3].map((seat) => ({
      session: String(seat),
      name: '玩家' + seat,
      ready: true,
      joined: 1,
    }));
    start(room);
    const archived = structuredClone(room);
    archived.hongzhong!.drawn = archived.hongzhong!.wall[0];
    expect(() => restoreRoomRules(archived)).toThrow(RoomModeArchiveError);
    expect(() => restoreRoomRules({ ...room, reactions: { 1: 'hu' } })).toThrow(
      RoomModeArchiveError,
    );
    room.hongzhong!.wall[1] = room.hongzhong!.wall[0]!;
    expect(() => restoreRoomRules(room)).toThrow(RoomModeArchiveError);
  });
  it('plays sixteen hands through signed choices, restores private state and keeps the selected mode', () => {
    const online = new Set(['owner']);
    let room = newRoom('owner', '房主', 'hongzhong');
    room.members[0] = { session: 'owner', name: '房主', joined: 1, ready: true };
    expect(
      manageRoomBots(room, 'room:fill-bots', { commandId: 'fill' }, 0, online),
    ).toBeUndefined();
    expect(room.members.slice(1).every((m) => m?.botVersion === '1.0.0')).toBe(true);
    let hands = 0;
    for (let step = 0; step < 4000 && room.status === 'playing'; step++) {
      if (step % 13 === 0) room = restoreRoomRules(JSON.parse(JSON.stringify(roomForSave(room))));
      if (room.practiceTurnAt !== undefined) {
        expect(tickBots(room, online, room.practiceTurnAt)).toBe(true);
        continue;
      }
      const state = view(room, 'owner', online, 'secret');
      expect(state.players.slice(1).some((p) => p?.hand)).toBe(false);
      expect(state.players.reduce((sum, p) => sum + p!.score, 0)).toBe(0);
      if (state.nextHandToken) {
        hands++;
        expect(state.nextHandReady).toEqual([1, 2, 3]);
        confirmNextHand(room, 0, state.nextHandToken, online, 'secret');
        continue;
      }
      const offered = choices(room, 0, 'secret');
      const choice = offered.find((c) => c.view.kind === 'hu') ?? offered[0]!;
      expect(choice).toBeDefined();
      if (choice.action.type === 'SUBMIT_REACTION') room.reactions[0] = choice.action.responseType;
      else {
        apply(room, choice.action);
        room.epoch++;
      }
      advance(room);
    }
    expect(hands).toBe(15);
    expect(room.status).toBe('completed');
    expect(view(room, 'owner', online, 'secret').hand).toBe(16);
    expect(() => restoreRoomRules({ ...room, ruleSetId: 'nanjing-open' })).toThrow();
    rematch(room);
    expect(room.ruleSetId).toBe('hongzhong');
    expect(room.hongzhong).toBeUndefined();
  });
});
