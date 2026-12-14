import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createGame } from '@nanjing-mahjong/game-core';
import { tableStatus } from '../../apps/web/src/table-status';
import { MahjongTable } from '../../apps/web/src/MahjongTable';
import { advance, apply, view } from '../../apps/server/src/table';
import {
  eventRoom,
  buGangRoom,
  ordinary,
  setEventHand,
} from '../../apps/server/test/event-fixture';
import { twoPlayerRoom } from '../../apps/server/test/two-player-fixture';

const online = new Set(['p0', 'p1', 'p2', 'p3']);
const roomFactories = [
  ['two-player', twoPlayerRoom],
  ['four-player', eventRoom],
] as const;
const state = () => {
  const room = eventRoom();
  setEventHand(room, 0, [ordinary('wan-1-1')]);
  return view(room, 'p0', online, 'secret');
};

describe('table state wording', () => {
  it('shows the local turn and handles an unknown phase', () => {
    const room = state();
    expect(tableStatus(room, true, false).title).toBe('轮到你出牌');
    room.current = 1;
    expect(tableStatus(room, true, false)).toEqual({ title: '', hint: '' });
    Object.assign(room.players[1]!, { name: '人机 V1.0.1', botVersion: '1.0.1' });
    expect(tableStatus(room, true, false)).toEqual({ title: '', hint: '' });
    room.phase = 'waiting-for-draw';
    expect(tableStatus(room, true, false)).toEqual({ title: '', hint: '' });
    room.phase = 'unknown';
    expect(tableStatus(room, true, false).title).toBe('正在同步牌局状态');
  });

  it.each(roomFactories)('shows only private discard choices in a %s room', (_, create) => {
    const saved = create();
    saved.match!.currentHand = {
      ...createGame({ ruleSetId: saved.ruleSetId }),
      phase: 'playing',
      turnStage: 'waiting-for-discard',
      pendingAction: { type: 'discard', playerIndex: 0, seat: 'east' },
      wall: [ordinary('tong-9-4')],
    };
    setEventHand(saved, 0, [ordinary('wan-7-4')]);
    setEventHand(saved, 1, [ordinary('wan-7-1'), ordinary('wan-7-2')]);
    const render = (room: ReturnType<typeof state>) =>
      renderToStaticMarkup(
        createElement(MahjongTable, {
          room,
          connected: true,
          pending: false,
          onAction: () => {},
          readable: (value) => value,
        }),
      );

    apply(saved, { type: 'DISCARD_TILE', tileId: 'wan-7-4' });
    advance(saved);
    const discarder = view(saved, 'p0', online, 'secret');
    const responder = view(saved, 'p1', online, 'secret');
    expect(discarder.phase).toBe('waiting-for-reaction');
    const responseHtml = render(responder);
    expect(responseHtml).toContain('请选择响应操作');
    expect(responseHtml).toContain('data-kind="peng"');
    expect(responseHtml).toContain('data-kind="pass"');
    if (discarder.players.length === 4) {
      const bystander = view(saved, 'p2', online, 'secret');
      expect(tableStatus(bystander, true, false)).toEqual({ title: '', hint: '' });
      expect(render(bystander)).not.toContain('turn-banner');
    }

    saved.reactions['1'] = 'pass';
    advance(saved);
    const opponentTurn = view(saved, 'p0', online, 'secret');
    expect(opponentTurn.phase).toBe('waiting-for-discard');
    expect(opponentTurn.current).toBe(1);
    for (const room of [discarder, opponentTurn]) {
      const html = render(room);
      if (room.players.length === 4) {
        expect(html).toContain('tile small latest');
        expect(html).not.toContain('last-discard-note');
        expect(html.includes('jinling-wind--1 is-current')).toBe(room === opponentTurn);
      } else expect(html).toContain('最新弃牌');
      expect(html).not.toMatch(/turn-banner|response-source|行动中|data-kind="(?:peng|pass)"/);
    }
  });

  it('keeps the public rob-kong declaration and handles views with no window metadata', () => {
    const kong = buGangRoom();
    apply(kong, { type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'meld-1' });
    const rob = view(kong, 'p1', online, 'secret');
    rob.lastDiscard = { id: 'old', label: '9筒', family: 'tong' };
    expect(tableStatus(rob, true, false).title).toBe('玩家0声明补杠 · 等待抢补杠胡响应');
    delete rob.responseWindow;
    expect(tableStatus(rob, true, false)).toEqual({ title: '请选择响应操作', hint: '' });
    rob.actions.choices = [];
    expect(tableStatus(rob, true, false)).toEqual({ title: '', hint: '' });
  });

  it('prioritizes disconnect, pause, submission and unknown confirmation', () => {
    const room = state();
    room.paused = true;
    room.players[2]!.connected = false;
    expect(tableStatus(room, false, true).title).toBe('正在重连并恢复房间状态');
    expect(tableStatus(room, true, true).hint).toContain('等待玩家2重连');
    room.paused = false;
    expect(tableStatus(room, true, true).title).toBe('正在提交操作…');
    expect(tableStatus(room, true, false, true).title).toBe('尚未收到操作确认');
    expect(tableStatus(room, true, false).title).toBe('轮到你出牌');
  });

  it('keeps the private initial decision queue anonymous', () => {
    const room = state();
    room.phase = 'waiting-for-di-hu-decision';
    room.current = null;
    room.actions.choices = [];
    expect(tableStatus(room, true, false).hint).toBe('等待开局确认完成');
    room.actions.choices = [{ kind: 'di-hu', label: '报地胡', token: 'private-token' }];
    expect(tableStatus(room, true, false).hint).toBe('请选择报地胡或不报');
    expect(JSON.stringify(tableStatus(room, true, false))).not.toContain('private-token');
  });

  it('shows review confirmations and suppresses countdowns while paused or disconnected', () => {
    const room = state();
    room.result = '流局';
    room.nextHandToken = 'review';
    room.nextHandReady = [0, 1];
    room.nextHandSeconds = 30;
    expect(tableStatus(room, true, false).hint).toContain(
      '你已确认 · 2/4 已确认，等待玩家2、玩家3',
    );
    expect(tableStatus(room, true, false).hint).toContain('30 秒后自动开始');
    expect(tableStatus(room, false, false).hint).not.toContain('30');
    room.paused = true;
    expect(tableStatus(room, true, false).hint).not.toContain('30');
    room.paused = false;
    room.result = null;
    expect(tableStatus(room, true, false).title).toBe('轮到你出牌');
    expect(tableStatus(room, true, false).hint).not.toContain('已确认');
  });

  it('renders no active turn or enabled action while disconnected or confirmation is unknown', () => {
    const saved = buGangRoom();
    apply(saved, { type: 'DECLARE_BU_GANG', playerIndex: 0, meldId: 'meld-1' });
    const room = view(saved, 'p1', online, 'secret');
    for (const props of [
      { connected: false, confirmationUnknown: false },
      { connected: true, confirmationUnknown: true },
    ]) {
      const html = renderToStaticMarkup(
        createElement(MahjongTable, {
          room,
          ...props,
          pending: false,
          onAction: () => {},
          readable: (value) => value,
        }),
      );
      expect(html).not.toContain(' active');
      expect(html).toMatch(/<button[^>]*data-kind="hu"[^>]*disabled=""/);
      expect(html).not.toContain('your-turn');
    }
  });
});
