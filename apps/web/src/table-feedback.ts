import type { RoomView, TableEvent } from '@nanjing-mahjong/shared-types';
import { newDiHuSeats } from './table-notifications';
export { collectTableEvents as collectTableFeedback } from './table-notifications';

export type TableSound =
  | 'deal'
  | 'discard'
  | 'flower'
  | 'peng'
  | 'gang'
  | 'hu'
  | 'self-draw'
  | 'flower-kong'
  | 'declare-di-hu'
  | 'rob-bu-gang'
  | 'hua-kai'
  | 'gang-kai'
  | 'four-winds-gathered'
  | 'two-mouths'
  | 'three-mouths'
  | 'package'
  | 'three-pure'
  | 'special'
  | 'draw'
  | 'match-end';
export type SoundMode = 'xiaoxiao' | 'xuejie' | 'pika' | 'mute';

const sharedSounds = new Set<TableSound>(['deal', 'discard', 'special', 'draw', 'match-end']);

function soundUrl(sound: TableSound, voice: Exclude<SoundMode, 'mute'>) {
  if (
    voice === 'xiaoxiao' ||
    sharedSounds.has(sound) ||
    (voice === 'xuejie' && sound === 'three-pure')
  )
    return `/sounds/${sound}.wav`;
  return `/sounds/${voice}/${sound}.wav`;
}

export interface TableFeedback {
  id: number;
  hand: number;
  kind: 'discard' | 'meld' | 'result';
  seat?: number;
  tileId?: string;
  meldIndex?: number;
  meldKind?: 'peng' | 'ming-gang' | 'an-gang' | 'bu-gang';
  fromRiver?: { seat: number; count: number; revision: number };
}

export function soundForEvent(
  event: TableEvent,
  scores: RoomView['scores'] = [],
  winnerSeat?: number,
): TableSound | null {
  switch (event.type) {
    case 'hand-started':
      return 'deal';
    case 'tile-discarded':
      return 'discard';
    case 'flower-replaced':
      return 'flower';
    case 'peng':
      return 'peng';
    case 'ming-gang':
    case 'an-gang':
    case 'bu-gang':
      return 'gang';
    case 'special-rule-confirmed':
      return event.rule === 'follow-discard' ? 'special' : event.rule;
    case 'mouth-locked':
      return event.mouths === 2 ? 'two-mouths' : 'three-mouths';
    case 'hu': {
      const reasons = scores
        .filter(
          (score) =>
            score.hand === event.hand && score.transfers.some(({ to }) => to === winnerSeat),
        )
        .flatMap((score) => score.reason.split('、'));
      if (
        reasons.includes('three-mouth') ||
        reasons.includes('three-pure') ||
        event.summary === '三嘴胡牌' ||
        event.summary === '三清胡牌'
      )
        return 'package';
      if (event.summary === '抢补杠胡') return 'rob-bu-gang';
      if (event.summary === '杠上开花') return 'gang-kai';
      if (event.summary !== '自摸胡')
        return event.fromSeat === null &&
          ['天胡', '四红中', '硬七对', '七对', '海底捞月'].includes(event.summary)
          ? 'self-draw'
          : 'hu';
      if (reasons.includes('hua-kai')) return 'hua-kai';
      if (reasons.includes('gang-kai')) return 'gang-kai';
      return 'self-draw';
    }
    case 'draw':
      return 'draw';
    case 'score-changed':
      return event.reason === 'four-identical-discards' ? 'special' : null;
    default:
      return null;
  }
}

export function latestDiscardTile(room: RoomView) {
  if (room.lastDiscard) return room.lastDiscard;
  // The engine clears lastDiscard when the next player draws. Use public history for the marker.
  const latest = [...room.tableEvents]
    .reverse()
    .find(
      (event) =>
        event.hand === room.hand &&
        (event.type === 'tile-discarded' || event.type === 'peng' || event.type === 'ming-gang'),
    );
  if (latest?.type !== 'tile-discarded') return undefined;
  const tile = room.players[latest.seat]?.discards.at(-1);
  if (tile?.family === latest.tile.family && tile.label === latest.tile.label) return tile;
  return undefined;
}

export function visualForEvent(
  event: TableEvent,
  room: RoomView,
  previous?: RoomView | null,
): TableFeedback | null {
  const base = { id: event.id, hand: event.hand };
  switch (event.type) {
    case 'tile-discarded': {
      const tile = room.players[event.seat]?.discards.at(-1);
      return tile?.id === latestDiscardTile(room)?.id &&
        tile?.family === event.tile.family &&
        tile?.label === event.tile.label
        ? { ...base, kind: 'discard', seat: event.seat, tileId: tile.id }
        : null;
    }
    case 'peng':
    case 'ming-gang':
    case 'an-gang':
    case 'bu-gang': {
      const meldIndex = room.players[event.seat]?.melds.findIndex(
        (m) =>
          m.kind === event.type &&
          (!('fromSeat' in event) || m.fromSeat === event.fromSeat) &&
          m.tiles.some((t) => t.label === event.tile.label && t.family === event.tile.family),
      );
      if (meldIndex === undefined || meldIndex < 0) return null;
      const feedback = {
        ...base,
        kind: 'meld',
        seat: event.seat,
        meldIndex,
        meldKind: event.type,
      } as const;
      if (event.type !== 'peng') return feedback;
      const before =
        previous?.hand === room.hand && previous.id === room.id
          ? previous.players[event.fromSeat]?.discards
          : undefined;
      const source = before?.at(-1);
      const after = room.players[event.fromSeat]?.discards;
      const fromRiver =
        before &&
        after &&
        source?.label === event.tile.label &&
        source.family === event.tile.family &&
        before.length === after.length + 1 &&
        after.every((tile, i) => tile.id === before[i]?.id)
          ? { seat: event.fromSeat, count: after.length, revision: room.revision }
          : undefined;
      return { ...feedback, fromRiver };
    }
    case 'hu':
    case 'draw':
    case 'hand-settled':
      return { ...base, kind: 'result' };
    default:
      // Special rules/locks use the existing notice's emphasis, with no second message.
      return null;
  }
}

function flowerVoiceEvents(events: readonly TableEvent[]): Set<number> {
  const spoken = new Set<number>();
  let openingHand: number | undefined;
  let previousFlower: { hand: number; seat: number } | undefined;
  for (const event of events) {
    if (event.type === 'flower-replaced') {
      if (
        event.hand !== openingHand &&
        (event.hand !== previousFlower?.hand || event.seat !== previousFlower.seat)
      )
        spoken.add(event.id);
      previousFlower = event;
      continue;
    }
    if (event.type === 'hand-started') openingHand = event.hand;
    if (
      event.type === 'tile-discarded' ||
      event.type === 'an-gang' ||
      event.type === 'ming-gang' ||
      event.type === 'bu-gang'
    )
      openingHand = undefined;
    // A draw event separates individual flowers within one replacement chain.
    if (
      event.type !== 'tile-drawn' ||
      event.hand !== previousFlower?.hand ||
      event.seat !== previousFlower.seat
    )
      previousFlower = undefined;
  }
  return spoken;
}

export function readSoundMode(): SoundMode {
  try {
    const mode = localStorage.getItem('mj_sound_mode');
    if (mode === 'xiaoxiao' || mode === 'xuejie' || mode === 'pika' || mode === 'mute') return mode;
    return localStorage.getItem('mj_sound_muted') === '1' ? 'mute' : 'xiaoxiao';
  } catch {
    return 'xiaoxiao';
  }
}

export function saveSoundMode(mode: SoundMode) {
  try {
    localStorage.setItem('mj_sound_mode', mode);
  } catch {
    // Storage may be unavailable; the in-memory preference still takes effect.
  }
}

const commonSounds = ['discard', 'peng', 'gang', 'hu', 'self-draw', 'flower'] as const;
const soundTimeoutMs = 2000;

export function createTableAudio(
  initialMode: SoundMode,
  makeAudio?: (sound: TableSound, voice: Exclude<SoundMode, 'mute'>) => HTMLAudioElement,
  isVisible = () => document.visibilityState === 'visible',
) {
  let mode = initialMode;
  let activated = false;
  let queue: TableSound[] = [];
  let active: HTMLAudioElement | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const prepared = new Map<TableSound, HTMLAudioElement>();

  function prepare() {
    prepared.clear();
    if (makeAudio || !activated || mode === 'mute' || !isVisible()) return;
    for (const sound of commonSounds) {
      try {
        prepared.set(sound, new Audio(soundUrl(sound, mode)));
      } catch {
        // Preloading is optional. Try again on the live event.
      }
    }
  }

  function takeAudio(sound: TableSound, voice: Exclude<SoundMode, 'mute'>) {
    if (makeAudio) return makeAudio(sound, voice);
    const clip = prepared.get(sound);
    prepared.delete(sound);
    return clip && !clip.error ? clip : new Audio(soundUrl(sound, voice));
  }

  function clear() {
    queue = [];
    const audio = active;
    active = null;
    clearTimeout(timer);
    if (audio) {
      audio.onended = audio.onerror = null;
      try {
        audio.pause();
      } catch {
        // Audio failure must not escape into room event consumption.
      }
    }
  }
  function next() {
    if (active || !queue.length) return;
    if (mode === 'mute' || !activated || !isVisible()) return clear();
    const sound = queue.shift()!;
    try {
      const audio = takeAudio(sound, mode);
      active = audio;
      const finish = () => {
        if (active !== audio) return;
        active = null;
        clearTimeout(timer);
        audio.onended = audio.onerror = null;
        try {
          audio.pause();
        } catch {
          // A broken media element must not prevent the next event.
        }
        next();
      };
      audio.volume = sound === 'discard' ? 0.25 : 0.45;
      audio.onended = audio.onerror = finish;
      // A slow download must not consume the time allowed for the spoken phrase.
      timer = setTimeout(finish, soundTimeoutMs);
      void audio.play().then(() => {
        if (active !== audio) return;
        clearTimeout(timer);
        timer = setTimeout(finish, soundTimeoutMs);
      }, finish);
    } catch {
      active = null;
      clearTimeout(timer);
      next();
    }
  }
  return {
    activate() {
      if (activated) return;
      activated = true;
      prepare();
    },
    setMode(value: SoundMode) {
      if (mode === value) return;
      mode = value;
      clear();
      prepare();
    },
    enqueue(events: TableEvent[], room?: RoomView, previous: RoomView | null = null) {
      if (mode === 'mute' || !activated || !isVisible()) return;
      if (room) {
        queue.push(...newDiHuSeats(room, previous).map(() => 'declare-di-hu' as const));
      }
      let flowers: Set<number> | undefined;
      for (const event of events) {
        if (event.type === 'flower-replaced') {
          flowers ??= flowerVoiceEvents(room?.tableEvents ?? events);
          if (!flowers.has(event.id)) continue;
        }
        if (event.type === 'hu') {
          for (const seat of new Set(event.winnerSeats)) {
            const sound = soundForEvent(event, room?.scores, seat);
            if (sound) queue.push(sound);
          }
        } else {
          const sound = soundForEvent(event);
          if (sound) queue.push(sound);
        }
      }
      if (previous?.status === 'playing' && room?.status === 'completed') queue.push('match-end');
      next();
    },
    clear,
  };
}
