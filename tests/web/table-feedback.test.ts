import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TableEvent } from '@nanjing-mahjong/shared-types';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  collectTableFeedback,
  createTableAudio,
  readSoundMode,
  saveSoundMode,
  soundForEvent,
  visualForEvent,
} from '../../apps/web/src/table-feedback';
import {
  collectTableNotices,
  createNotificationCursor,
} from '../../apps/web/src/table-notifications';
import { updateTableHistory } from '../../apps/web/src/table-history';
import { SoundSettings } from '../../apps/web/src/SoundSettings';
import { TableNotification } from '../../apps/web/src/TableNotification';
import { activeTableBroadcasts, collectTableBroadcasts } from '../../apps/web/src/table-broadcasts';
import { view } from '../../apps/server/src/table';
import { eventRoom } from '../../apps/server/test/event-fixture';
import { settlementRoom } from './hand-result-fixture';

const base = { id: 1, sequence: 1, hand: 1 };
const tile = { family: 'wan', label: '1万' };
const peng: TableEvent = { ...base, type: 'peng', seat: 1, fromSeat: 0, tile };
const roomView = () => view(eventRoom(), 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'secret');
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('confirmed event sound and visual mapping', () => {
  it.each([
    [{ type: 'peng', seat: 1, fromSeat: 0, tile }, 'peng', null],
    [{ type: 'ming-gang', seat: 1, fromSeat: 0, tile }, 'gang', null],
    [{ type: 'an-gang', seat: 1, tile }, 'gang', null],
    [{ type: 'bu-gang', seat: 1, fromSeat: 0, tile }, 'gang', null],
    [{ type: 'hu', winnerSeats: [1], fromSeat: null, summary: '自摸胡' }, 'self-draw', 'result'],
    [{ type: 'hu', winnerSeats: [1], fromSeat: 0, summary: '点炮胡' }, 'hu', 'result'],
    [{ type: 'hu', winnerSeats: [1], fromSeat: 0, summary: '抢补杠胡' }, 'rob-bu-gang', 'result'],
    [{ type: 'hu', winnerSeats: [1, 2, 3], fromSeat: 0, summary: '点炮胡' }, 'hu', 'result'],
    [{ type: 'draw', summary: '流局' }, 'draw', 'result'],
    [
      { type: 'hand-settled', result: 'hu', winnerSeats: [1, 2], changes: [], summary: '点炮胡' },
      null,
      'result',
    ],
    [{ type: 'special-rule-confirmed', rule: 'flower-kong', seat: 1 }, 'flower-kong', null],
    [
      { type: 'special-rule-confirmed', rule: 'four-winds-gathered', seat: 1 },
      'four-winds-gathered',
      null,
    ],
    [{ type: 'special-rule-confirmed', rule: 'three-pure', seat: 1 }, 'three-pure', null],
    [{ type: 'special-rule-confirmed', rule: 'follow-discard', seat: 1 }, 'special', null],
    [{ type: 'mouth-locked', seat: 1, fromSeat: 0, mouths: 2 }, 'two-mouths', null],
    [{ type: 'mouth-locked', seat: 1, fromSeat: 0, mouths: 3 }, 'three-mouths', null],
    [{ type: 'hand-started', dealer: 0 }, 'deal', null],
    [{ type: 'tile-drawn', seat: 0 }, null, null],
    [{ type: 'flower-replaced', seat: 0, flower: tile }, 'flower', null],
    [{ type: 'score-changed', changes: [], reason: 'flower-kong-created' }, null, null],
  ] as const)('maps only the public fact %j', (fields, sound, kind) => {
    const event = { ...base, ...fields } as TableEvent;
    expect(soundForEvent(event)).toBe(sound);
    expect(visualForEvent(event, roomView())?.kind ?? null).toBe(kind);
    expect(collectTableBroadcasts([event], roomView(), null).length > 0).toBe(
      event.type !== 'tile-drawn',
    );
    if (event.type === 'special-rule-confirmed' || event.type === 'mouth-locked') {
      const room = roomView();
      const cursor = createNotificationCursor();
      collectTableNotices(cursor, room);
      room.tableEvents = [event];
      const notice = collectTableNotices(cursor, room)[0]!;
      expect(renderToStaticMarkup(createElement(TableNotification, { notice }))).toContain(
        'notice-emphasis',
      );
    }
  });

  it('maps a confirmed peng to its public meld and the vacated river slot only across a matching snapshot', () => {
    const room = roomView();
    const previous = structuredClone(room);
    previous.players[0]!.discards = [{ ...tile, id: 'visible-discard' }];
    room.players[0]!.discards = [];
    room.players[1]!.melds = [{ kind: 'peng', fromSeat: 0, tiles: [tile, tile, tile] }];
    expect(visualForEvent(peng, room, previous)).toMatchObject({
      meldIndex: 0,
      meldKind: 'peng',
      fromRiver: { seat: 0, count: 0 },
    });
    expect(visualForEvent(peng, room)?.fromRiver).toBeUndefined();
    room.players[1]!.melds = [];
    expect(visualForEvent(peng, room, previous)).toBeNull();
  });

  it.each(['three-mouth', 'three-pure'] as const)(
    'recognizes the confirmed %s settlement',
    (mode) => {
      const saved = settlementRoom(mode);
      const room = view(saved, 'p0', new Set(['p0', 'p1', 'p2', 'p3']), 'secret');
      const [hu] = room.tableEvents.filter((event) => event.type === 'hu');
      expect(soundForEvent(hu!, room.scores, hu!.winnerSeats[0])).toBe('package');
      expect(room.tableEvents).not.toContainEqual(
        expect.objectContaining({ type: 'special-rule-confirmed', rule: 'three-pure' }),
      );
    },
  );

  it.each([
    ['self-draw、hua-kai', '花开', 'hua-kai'],
    ['self-draw、gang-kai', '杠开', 'gang-kai'],
    ['three-mouth、self-draw、gang-kai', '三嘴自摸外包', 'package'],
    ['three-pure、discard', '三清外包', 'package'],
    ['self-draw、hua-kai、gang-package', '杠后承包花开', 'hua-kai'],
    ['global、discard', '全球包子', 'hu'],
  ])('maps the winning seat and hand for %s (%s)', (reason, _label, sound) => {
    const selfDraw = reason.includes('self-draw');
    const hu: TableEvent = {
      ...base,
      hand: 2,
      type: 'hu',
      winnerSeats: [1, 2],
      fromSeat: selfDraw ? null : 0,
      summary: selfDraw ? '自摸胡' : '点炮胡',
    };
    const score = { hand: 2, reason, transfers: [{ from: 0, to: 1, amount: 20 }] };
    const oldScore = { ...score, hand: 1, reason: 'three-mouth' };
    expect(soundForEvent(hu, [oldScore, score], 1)).toBe(sound);
    expect(soundForEvent(hu, [oldScore, score], 2)).toBe(selfDraw ? 'self-draw' : 'hu');
    expect(soundForEvent(hu, [oldScore], 1)).toBe(selfDraw ? 'self-draw' : 'hu');
  });

  it('targets only an authoritative current discard and never exposes a concealed kong face', () => {
    const room = roomView();
    const discard: TableEvent = { ...base, type: 'tile-discarded', seat: 0, tile };
    expect(visualForEvent(discard, room)).toBeNull();
    const visible = { ...tile, id: 'wan-1-1' };
    room.players[0]!.discards = [visible];
    room.lastDiscard = visible;
    expect(visualForEvent(discard, room)).toEqual({
      id: 1,
      hand: 1,
      kind: 'discard',
      seat: 0,
      tileId: visible.id,
    });
    expect(soundForEvent(discard)).toBe('discard');
    expect(collectTableBroadcasts([discard], room, null)).toEqual([]);
    room.lastDiscard = { ...visible, id: 'wan-1-2' };
    expect(visualForEvent(discard, room)).toBeNull();
    delete room.lastDiscard;
    room.tableEvents = [discard];
    expect(visualForEvent(discard, room)).toMatchObject({ kind: 'discard', tileId: visible.id });
    room.tableEvents.push({ ...discard, id: 2, sequence: 2, type: 'peng', seat: 1, fromSeat: 0 });
    expect(visualForEvent(discard, room)).toBeNull();
    expect(
      JSON.stringify(
        visualForEvent(
          {
            ...base,
            type: 'an-gang',
            seat: 1,
            tile: { family: 'wan', label: 'hidden-face-sentinel' },
          },
          room,
        ),
      ),
    ).not.toContain('sentinel');
  });

  it('pairs a confirmed rule with its authoritative amounts and labels unpaired movements', () => {
    const room = roomView();
    const changes = [0, 1, 2, 3].map((seat) => ({ seat, delta: seat === 1 ? 30 : -10 }));
    const score: TableEvent = {
      ...base,
      id: 3,
      sequence: 3,
      type: 'score-changed',
      reason: 'four-winds-gathered',
      changes,
    };
    const awarded = {
      ...base,
      id: 2,
      sequence: 2,
      type: 'special-rule-confirmed',
      rule: 'four-winds-gathered',
      seat: 1,
    } as const;
    const first = collectTableBroadcasts([score], room, null);
    expect(first).toMatchObject([{ text: '四风归齐', changes }]);
    expect(collectTableBroadcasts([awarded, score], room, null)).toMatchObject([
      { id: '2', text: '四风归齐', seat: 1, changes },
    ]);
    const redirected = [
      { seat: 0, delta: 30 },
      { seat: 3, delta: -30 },
    ];
    const next = collectTableBroadcasts([awarded, { ...score, changes: redirected }], room, null);
    expect(next).toMatchObject([
      { text: '四风归齐', seat: 1 },
      { text: '四风归齐', changes: redirected },
    ]);
    expect(next[1]?.seat).toBeUndefined();
    expect(activeTableBroadcasts([...next, ...first]).map(({ id }) => id)).toEqual(['2', '3']);
  });

  it('announces only new publicly confirmed states', () => {
    const room = roomView();
    const previous = structuredClone(room);
    room.paused = true;
    room.players[1]!.diHu = true;
    room.responseWindow = { source: 'bu-gang', actorSeat: 2 };
    expect(collectTableBroadcasts([], room, null)).toEqual([]);
    expect(collectTableBroadcasts([], room, room)).toEqual([]);
    expect(collectTableBroadcasts([], room, previous)).toMatchObject([
      { text: '牌局暂停' },
      { text: '等待抢补杠响应', seat: 2 },
      { text: '报地胡', seat: 1 },
    ]);
  });

  it('baselines, orders, deduplicates IDs and keeps notice/history consumption independent', () => {
    const room = roomView();
    const cursor = createNotificationCursor();
    const notices = createNotificationCursor();
    room.tableEvents = [{ ...peng, id: 80, sequence: 100 }];
    expect(collectTableFeedback(cursor, room)).toEqual([]);
    collectTableNotices(notices, room);
    room.tableEvents.push(
      { ...peng, id: 12, sequence: 103 },
      { ...peng, id: 10, sequence: 101 },
      { ...peng, id: 10, sequence: 102 },
    );
    expect(collectTableFeedback(cursor, room).map((event) => event.id)).toEqual([10, 12]);
    expect(collectTableNotices(notices, room).map((notice) => notice.id)).toEqual([10, 12]);
    const saved = structuredClone(cursor);
    updateTableHistory(null, room);
    expect(cursor).toEqual(saved);
    expect(collectTableFeedback(cursor, room)).toEqual([]);
    room.tableEvents = [{ ...peng, id: 80, sequence: 100 }];
    expect(collectTableFeedback(cursor, room)).toEqual([]);
    room.tableEvents.push({ ...peng, id: 13, sequence: 104, hand: 2 });
    expect(collectTableFeedback(cursor, room).map((event) => event.id)).toEqual([13]);
    expect(collectTableFeedback(createNotificationCursor(), room)).toEqual([]);
    room.id = 'new-room';
    expect(collectTableFeedback(cursor, room)).toEqual([]);
    room.status = 'waiting';
    room.tableEvents = [];
    collectTableFeedback(cursor, room);
    room.tableEvents = [{ ...peng, id: 14, sequence: 105 }];
    expect(collectTableFeedback(cursor, room)).toHaveLength(1);
  });
});

function audioFixture() {
  const media: HTMLAudioElement[] = [];
  const played: string[] = [];
  let visible = true;
  const audio = createTableAudio(
    'xiaoxiao',
    (sound) => {
      played.push(sound);
      const element = {
        volume: 1,
        onended: null,
        onerror: null,
        play: vi.fn().mockResolvedValue(undefined),
        pause: vi.fn(),
      } as unknown as HTMLAudioElement;
      media.push(element);
      return element;
    },
    () => visible,
  );
  return {
    audio,
    media,
    played,
    hide: () => {
      visible = false;
    },
  };
}

describe('native audio queue failure and mute isolation', () => {
  it('gives a late start its own playback time and still advances a stalled clip', async () => {
    vi.useFakeTimers();
    const start = Promise.withResolvers<void>();
    const first = { play: () => start.promise, pause: vi.fn() };
    const second = { play: vi.fn().mockResolvedValue(undefined), pause: vi.fn() };
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
    const audio = createTableAudio('xiaoxiao', factory, () => true);
    audio.activate();
    audio.enqueue([peng, peng]);
    vi.advanceTimersByTime(1800);
    start.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(first.pause).not.toHaveBeenCalled();
    expect(second.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(second.play).toHaveBeenCalledOnce();
    audio.clear();
  });

  it('preloads common clips silently once per selection and replaces a failed preload', () => {
    const clips: { src: string; play: ReturnType<typeof vi.fn>; error?: Error }[] = [];
    vi.stubGlobal(
      'Audio',
      class {
        play = vi.fn().mockResolvedValue(undefined);
        pause = vi.fn();
        constructor(public src: string) {
          clips.push(this);
        }
      },
    );
    const audio = createTableAudio('mute', undefined, () => true);
    audio.activate();
    expect(clips).toHaveLength(0);
    audio.setMode('xiaoxiao');
    audio.activate();
    expect(clips).toHaveLength(6);
    expect(clips.every((clip) => !clip.play.mock.calls.length)).toBe(true);
    const prepared = clips.find((clip) => clip.src === '/sounds/peng.wav')!;
    audio.enqueue([peng]);
    expect(prepared.play).toHaveBeenCalledOnce();
    audio.setMode('xuejie');
    const failed = clips.find((clip) => clip.src === '/sounds/xuejie/peng.wav')!;
    failed.error = new Error('load failed');
    audio.enqueue([peng]);
    expect(failed.play).not.toHaveBeenCalled();
    expect(clips.at(-1)?.src).toBe(failed.src);
    expect(clips.at(-1)?.play).toHaveBeenCalledOnce();
    audio.clear();
  });

  it('silences every opening and speaks once per live flower chain across snapshots', () => {
    const { audio, media, played } = audioFixture();
    const room = roomView();
    const cursor = createNotificationCursor();
    const flower = { ...base, type: 'flower-replaced', seat: 0, flower: tile } as const;
    const draw = { ...base, type: 'tile-drawn', seat: 0 } as const;
    let finished = 0;
    const publish = (...events: TableEvent[]) => {
      for (const event of events) {
        const id = room.tableEvents.length + 1;
        room.tableEvents.push({ ...event, hand: room.hand, id, sequence: id });
      }
      audio.enqueue(collectTableFeedback(cursor, room), room);
      while (media[finished]) media[finished++]!.onended?.(new Event('ended'));
    };
    audio.activate();
    collectTableFeedback(cursor, room);
    publish({ ...base, type: 'hand-started', dealer: 0 }, flower, draw, flower);
    publish(draw, flower);
    expect(played).toEqual(['deal']);

    publish({ ...base, type: 'tile-discarded', seat: 1, tile }, draw, flower);
    publish(draw, flower, draw, flower);
    publish();
    expect(played).toEqual(['deal', 'discard', 'flower']);

    publish({ ...base, type: 'an-gang', seat: 0, tile }, draw, flower);
    publish(
      { ...base, type: 'tile-discarded', seat: 0, tile },
      { ...draw, seat: 1 },
      { ...flower, seat: 1 },
    );
    room.hand++;
    publish({ ...base, type: 'hand-started', dealer: 1 }, { ...flower, seat: 1 });
    expect(played).toEqual([
      'deal',
      'discard',
      'flower',
      'gang',
      'flower',
      'discard',
      'flower',
      'deal',
    ]);
    audio.clear();
  });

  it('plays report-di-hu for a new public declaration and queues the two winners independently', () => {
    const { audio, media, played } = audioFixture();
    const room = roomView();
    const previous = structuredClone(room);
    room.players[1]!.diHu = true;
    audio.activate();
    audio.enqueue([], room);
    expect(played).toEqual([]);
    audio.enqueue([], room, previous);
    expect(played).toEqual(['declare-di-hu']);
    media[0]!.onended?.(new Event('ended'));
    room.scores = [
      { hand: 1, reason: 'three-mouth、discard', transfers: [{ from: 3, to: 1, amount: 20 }] },
    ];
    audio.enqueue(
      [{ ...base, type: 'hu', winnerSeats: [1, 2], fromSeat: 0, summary: '点炮胡' }],
      room,
      room,
    );
    expect(played).toEqual(['declare-di-hu', 'package']);
    media[1]!.onended?.(new Event('ended'));
    expect(played).toEqual(['declare-di-hu', 'package', 'hu']);
    audio.clear();
  });

  it('does not autoplay on load, even with an enabled saved preference; never catches up', () => {
    const { audio, played } = audioFixture();
    audio.enqueue([peng]);
    audio.activate();
    expect(played).toEqual([]);
    audio.enqueue([peng]);
    expect(played).toEqual(['peng']);
    audio.clear();
  });
  it('plays in order and mute cancels active and pending sounds without replay', () => {
    const { audio, media, played } = audioFixture();
    audio.activate();
    audio.enqueue([peng, { ...base, type: 'draw', summary: '流局' }]);
    expect(played).toEqual(['peng']);
    audio.setMode('mute');
    expect(media[0]!.pause).toHaveBeenCalled();
    audio.enqueue([peng]);
    audio.setMode('xiaoxiao');
    expect(played).toEqual(['peng']);
    audio.enqueue([
      { ...base, type: 'hu', winnerSeats: [1], fromSeat: 0, summary: '点炮胡' },
      peng,
    ]);
    expect(played).toEqual(['peng', 'hu']);
    media[1]!.onended?.(new Event('ended'));
    expect(played).toEqual(['peng', 'hu', 'peng']);
    audio.clear();
  });
  it('drops background events and clears the queue instead of playing on return', () => {
    const { audio, hide, played } = audioFixture();
    audio.activate();
    hide();
    audio.enqueue([peng]);
    expect(played).toEqual([]);
  });
  it.each(['reject', 'error', 'timeout', 'throw'] as const)('continues after %s', async (mode) => {
    vi.useFakeTimers();
    const { audio, media, played } = audioFixture();
    audio.activate();
    audio.enqueue([peng]);
    if (mode === 'reject') {
      media[0]!.play = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
      audio.clear();
      const factory = vi.fn().mockReturnValueOnce(media[0]).mockReturnValue(media[0]);
      const rejected = createTableAudio('xiaoxiao', factory, () => true);
      rejected.activate();
      rejected.enqueue([peng, peng]);
      await Promise.resolve();
      await Promise.resolve();
      expect(factory).toHaveBeenCalledTimes(2);
      rejected.clear();
    } else {
      audio.enqueue([peng]);
      if (mode === 'error') media[0]!.onerror?.(new Event('error'));
      if (mode === 'timeout') vi.advanceTimersByTime(2000);
      if (mode === 'throw') {
        const factory = vi
          .fn()
          .mockImplementationOnce(() => {
            throw new Error('unsupported');
          })
          .mockReturnValue(media[0]);
        const unsupported = createTableAudio('xiaoxiao', factory, () => true);
        unsupported.activate();
        expect(() => unsupported.enqueue([peng, peng])).not.toThrow();
        expect(factory).toHaveBeenCalledTimes(2);
        unsupported.clear();
      } else expect(played).toEqual(['peng', 'peng']);
    }
    audio.clear();
  });
  it('a late rejection from a canceled audio does not stop a newer queue', async () => {
    let reject!: (reason: Error) => void;
    const first = {
      play: () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        }),
      pause: vi.fn(),
    };
    const second = { play: vi.fn().mockResolvedValue(undefined), pause: vi.fn() };
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValue(second);
    const audio = createTableAudio('xiaoxiao', factory, () => true);
    audio.activate();
    audio.enqueue([peng]);
    audio.setMode('mute');
    audio.setMode('xiaoxiao');
    audio.enqueue([peng]);
    reject(new Error('late rejection'));
    await Promise.resolve();
    expect(second.pause).not.toHaveBeenCalled();
    audio.clear();
  });
});

describe('local-only sound preference and accessible settings', () => {
  it('defaults to Xiaoxiao, preserves saved mute and round trips all sound choices', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    expect(readSoundMode()).toBe('xiaoxiao');
    values.set('mj_sound_muted', '1');
    expect(readSoundMode()).toBe('mute');
    for (const mode of ['xiaoxiao', 'xuejie', 'pika', 'mute'] as const) {
      saveSoundMode(mode);
      expect(readSoundMode()).toBe(mode);
      expect(values.get('mj_sound_mode')).toBe(mode);
    }
    values.set('mj_sound_mode', 'invalid');
    expect(readSoundMode()).toBe('mute');
    values.set('mj_sound_muted', '0');
    expect(readSoundMode()).toBe('xiaoxiao');
  });
  it('falls back to Xiaoxiao if storage is unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    expect(readSoundMode()).toBe('xiaoxiao');
    expect(() => saveSoundMode('xuejie')).not.toThrow();
  });
  it('renders a labeled, collapsed settings button', () => {
    const html = renderToStaticMarkup(
      createElement(SoundSettings, { mode: 'xiaoxiao', onChange: () => {} }),
    );
    expect(html).toContain('音效设置');
    expect(html).toContain('aria-expanded="false"');
  });
});
