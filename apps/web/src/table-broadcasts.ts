import { useEffect, useRef, useState } from 'react';
import type { RoomView, TableEvent, TableScoreChange } from '@nanjing-mahjong/shared-types';
import { newDiHuSeats } from './table-notifications';

export interface TableBroadcast {
  id: string;
  text: string;
  seat?: number;
  kind?: 'hu' | 'draw' | 'settled';
  duration?: number;
  flowerCount?: number;
  changes?: TableScoreChange[];
  live?: boolean;
}

const scoreTitles = {
  'an-gang-created': '暗杠',
  'ming-gang-created': '明杠',
  'bu-gang-created': '补杠',
  'flower-kong-created': '花杠',
  'follow-discard': '跟打一圈',
  'four-winds-gathered': '四风归齐',
  'four-identical-discards': '同牌打四张',
} as const;

const actionReasons = {
  'an-gang': 'an-gang-created',
  'ming-gang': 'ming-gang-created',
  'bu-gang': 'bu-gang-created',
  'flower-kong': 'flower-kong-created',
  'follow-discard': 'follow-discard',
  'four-winds-gathered': 'four-winds-gathered',
} as const;

type ScoreReason = keyof typeof scoreTitles;
type ScoringAction = keyof typeof actionReasons;
type ScoreEvent = Extract<TableEvent, { type: 'score-changed' }>;

const terminalReasons = new Set(['discard', 'self-draw', 'rob-bu-gang', 'three-pure', 'global']);
const specialHuNames = {
  'tian-hu': '天胡',
  'di-hu': '地胡',
  'hua-kai': '花开',
  'gang-kai': '杠开',
  'three-mouth': '三嘴包子',
  'three-pure': '三清包子',
  global: '全球包子',
  'gang-package': '杠后承包',
} as const;

function specialHu(room: RoomView, seat: number): string[] {
  const names = room.scores
    .filter((score) => score.hand === room.hand && score.calculation?.winner === seat)
    .flatMap((score) => score.reason.split('、'))
    .flatMap((reason) =>
      Object.hasOwn(specialHuNames, reason)
        ? specialHuNames[reason as keyof typeof specialHuNames]
        : [],
    );
  return [...new Set(names)];
}

export function activeTableBroadcasts(queue: TableBroadcast[]): TableBroadcast[] {
  const anchors = new Set<number | undefined>();
  let scorePending = false;
  return queue.filter(({ seat, changes }) => {
    const available = !anchors.has(seat) && !(changes && scorePending);
    anchors.add(seat);
    if (changes) scorePending = true;
    return available;
  });
}

export function collectTableBroadcasts(
  events: TableEvent[],
  room: RoomView,
  previous: RoomView | null,
): TableBroadcast[] {
  const displays: TableBroadcast[] = [];
  const actions: { reason: ScoreReason; sequence: number; display: TableBroadcast }[] = [];
  const scores: ScoreEvent[] = [];
  const discards: Extract<TableEvent, { type: 'tile-discarded' }>[] = [];
  let lastFlower: TableBroadcast | undefined;

  for (const event of events) {
    const id = String(event.id);
    if (event.type === 'tile-drawn') continue;
    if (event.type === 'flower-replaced') {
      if (lastFlower?.seat === event.seat && lastFlower.flowerCount) {
        lastFlower.flowerCount++;
        lastFlower.text = `补花 ×${lastFlower.flowerCount}`;
      } else {
        lastFlower = { id, text: '补花', seat: event.seat, flowerCount: 1, live: true };
        displays.push(lastFlower);
      }
      continue;
    }
    lastFlower = undefined;
    const scoringAction = event.type === 'special-rule-confirmed' ? event.rule : event.type;
    const reason = actionReasons[scoringAction as ScoringAction];
    if (reason && 'seat' in event) {
      const display: TableBroadcast = {
        id,
        text: scoreTitles[reason],
        seat: event.seat,
        duration: event.type === 'special-rule-confirmed' ? 1200 : 800,
      };
      displays.push(display);
      actions.push({ reason, sequence: event.sequence, display });
      continue;
    }
    switch (event.type) {
      case 'hand-started': {
        const name = room.players[event.dealer]?.name || '庄家';
        const dealer =
          previous?.status !== 'playing'
            ? `${name}坐庄`
            : previous.dealer === event.dealer
              ? '庄家继续坐庄'
              : `${name}接庄`;
        displays.push({ id, text: `第 ${event.hand} 手开始 · ${dealer}` });
        break;
      }
      case 'tile-discarded':
        discards.push(event);
        break;
      case 'peng':
        displays.push({ id, text: '碰', seat: event.seat, duration: 800 });
        break;
      case 'hu': {
        const label =
          event.summary === '自摸胡' ? '自摸' : event.summary === '点炮胡' ? '胡' : event.summary;
        for (const seat of new Set(event.winnerSeats)) {
          const text = [...new Set([label, ...specialHu(room, seat)])].join(' · ');
          displays.push({ id: `${id}-${seat}`, text, seat, kind: 'hu' });
        }
        break;
      }
      case 'draw':
        displays.push({ id, text: '流局', kind: 'draw' });
        break;
      case 'hand-settled':
        displays.push({ id, text: '本手结算', kind: 'settled' });
        break;
      case 'mouth-locked':
        displays.push({ id, text: event.mouths === 2 ? '锁两嘴' : '锁三嘴', seat: event.seat });
        break;
      case 'special-rule-confirmed':
        if (event.rule === 'three-pure') displays.push({ id, text: '三清', seat: event.seat });
        break;
      case 'score-changed':
        if (!event.reason.split('、').some((value) => terminalReasons.has(value))) {
          scores.push({ ...event, changes: event.changes.filter(({ delta }) => delta !== 0) });
          const text = Object.hasOwn(scoreTitles, event.reason)
            ? scoreTitles[event.reason as ScoreReason]
            : '分数变动';
          displays.push({ id, text, live: true });
        }
        break;
    }
  }

  const pairedScores = new Set<string>();
  let lastScorePosition = -1;
  for (const score of scores) {
    const id = String(score.id);
    const display = displays.find((item) => item.id === id)!;
    let position = displays.indexOf(display);
    display.changes = score.changes;
    display.duration = 1400;
    const paidSeats = score.changes.filter(({ delta }) => delta > 0).map(({ seat }) => seat);
    const candidates = actions.filter(({ reason, display }) => {
      if (reason !== score.reason) return false;
      return reason === 'follow-discard'
        ? score.changes.some(({ seat, delta }) => seat === display.seat && delta < 0)
        : paidSeats.length === 1 && paidSeats[0] === display.seat;
    });
    const candidate = candidates.find(({ display }) => !display.changes);
    const candidatePosition = candidate ? displays.indexOf(candidate.display) : -1;
    const sameReason = scores.filter((other) => other.reason === score.reason);
    if (
      candidate &&
      candidatePosition > lastScorePosition &&
      candidate.sequence < score.sequence &&
      (sameReason.length === 1
        ? candidates.length === 1
        : candidates.length === sameReason.length &&
          candidates.every(({ display }) => display.seat === candidate.display.seat))
    ) {
      candidate.display.changes = display.changes;
      candidate.display.duration = display.duration;
      pairedScores.add(id);
      position = candidatePosition;
    } else if (score.reason === 'four-identical-discards' && discards.length === 1) {
      const [discard] = discards;
      if (
        discard!.sequence < score.sequence &&
        score.changes.some(({ seat, delta }) => seat === discard!.seat && delta < 0)
      )
        display.seat = discard!.seat;
    }
    lastScorePosition = position;
  }

  if (previous) {
    const id = `state-${room.revision}`;
    if (previous.paused !== room.paused && room.status === 'playing') {
      displays.push({
        id: `${id}-paused`,
        text: room.paused ? '牌局暂停' : '牌局恢复',
        live: !room.paused,
      });
    }
    if (
      room.responseWindow?.source === 'bu-gang' &&
      (room.hand !== previous.hand ||
        previous.responseWindow?.source !== 'bu-gang' ||
        previous.responseWindow.actorSeat !== room.responseWindow.actorSeat)
    ) {
      displays.push({
        id: `${id}-gang`,
        text: '等待抢补杠响应',
        seat: room.responseWindow.actorSeat,
      });
    }
    for (const seat of newDiHuSeats(room, previous)) {
      displays.push({ id: `${id}-dihu-${seat}`, text: '报地胡', seat, live: true });
    }
  }
  return displays.filter(({ id }) => !pairedScores.has(id));
}

export function useTableBroadcasts() {
  const [queue, setQueue] = useState<TableBroadcast[]>([]);
  const active = activeTableBroadcasts(queue);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const scheduled = timers.current;
    return () => {
      for (const timer of scheduled.values()) clearTimeout(timer);
      scheduled.clear();
    };
  }, []);

  useEffect(() => {
    const scheduled = timers.current;
    for (const [id, timer] of scheduled) {
      if (active.some((item) => item.id === id)) continue;
      clearTimeout(timer);
      scheduled.delete(id);
    }
    for (const item of active) {
      if (scheduled.has(item.id)) continue;
      scheduled.set(
        item.id,
        setTimeout(() => {
          scheduled.delete(item.id);
          setQueue((pending) => pending.filter(({ id }) => id !== item.id));
        }, item.duration ?? 1200),
      );
    }
  }, [active]);

  return { active, setQueue };
}
