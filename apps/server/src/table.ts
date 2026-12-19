import { createHmac, randomBytes, randomInt } from 'node:crypto';
import { metric, stagingMetrics } from './staging-metrics.js';
import {
  dealHong,
  hongDeck,
  hongOffers,
  isHongCodeHit,
  hongActions,
  hongWaits,
  hongBotAction,
  decideHongYuque,
  hongYuque,
  hongRules,
  playHong,
  resolveHong,
  forcedHongWin,
  applyAction,
  decideDiscardTurn,
  defaultRoomBotVersion,
  getRoomBot,
  roomBotName,
  roomBotOptions,
  decideBot,
  createGame,
  createMatch,
  completeCurrentHand,
  prepareNextHand,
  settlePendingScoringEvents,
  getAvailableAnGangs,
  getAvailableBuGangs,
  getAvailableSelfDrawHu,
  getAvailableDiHuDecision,
  explainNanjingScore,
  getRuleSet,
  isFlowerTile,
  isRuleSetId,
  isValidHandResult,
  isValidPendingHuScoringEvent,
  threePure,
  reactionOffers,
} from '@nanjing-mahjong/game-core';
import type {
  RoomBotPengPlan,
  DefenseDiagnostic,
  GameAction,
  GameState,
  MatchState,
  Tile,
  OrdinaryTileFace,
  HongGame,
  HongTile,
  HongEvent,
  HongScore,
  ScoreTransfer,
} from '@nanjing-mahjong/game-core';
import type {
  RoomRuleSetId,
  RoomView,
  ActionChoice,
  ScoreLine,
  TableEvent,
  TableScoreChange,
  TileView,
  PublicTableTile,
  PublicScoreLine,
  RoomCommand,
  RoomEvent,
} from '@nanjing-mahjong/shared-types';

interface HumanMember {
  session: string;
  name: string;
  ready: boolean;
  joined: number;
  botVersion?: never;
}
interface BotMember {
  botVersion: string;
  session?: never;
}
export type Member = HumanMember | BotMember;
export const isHuman = (member: Member | null): member is HumanMember =>
  !!member && member.botVersion === undefined;

export const HAND_REVIEW_MS = 15_000;
export const ROOM_IDLE_MS = 30 * 60 * 1000;
const currentRules = 'V1.0.17';
const rulesFor = (id: RoomRuleSetId) =>
  id === 'hongzhong' ? 'HZ2' : id === 'nanjing-open-duo' ? 'V1.0.16' : currentRules;
const roomConfig = (id: RoomRuleSetId) => (id === 'hongzhong' ? hongRules : getRuleSet(id));
export interface SavedRoom {
  format: 1 | 2;
  ruleSetId?: RoomRuleSetId;
  /** Legacy archive marker. Cleared on restore when the owner seat exists. */
  practice?: true;
  practiceTurnAt?: number;
  botPengPlans?: Record<string, RoomBotPengPlan>;
  lastActivity?: number;
  hongzhong?: HongGame;
  rules:
    | 'HZ1'
    | 'HZ2'
    | 'V1.0.8'
    | 'V1.0.9'
    | 'V1.0.10'
    | 'V1.0.11'
    | 'V1.0.12'
    | 'V1.0.13'
    | 'V1.0.15'
    | 'V1.0.16'
    | typeof currentRules;
  id: string;
  host: number;
  members: (Member | null)[];
  status: RoomView['status'];
  revision: number;
  epoch: number;
  match?: MatchState;
  reactions: Record<string, string>;
  scores: ScoreLine[];
  tableEventSchemaVersion: 1 | 2;
  tableEvents: TableEvent[];
  nextTableEventId: number;
  nextTableEventSequence: number;
  remainingMs: number | null;
  nextHandReady?: number[];
}
export const newRoom = (
  session: string,
  name: string,
  ruleSetId: RoomRuleSetId = 'nanjing-open',
): SavedRoom => ({
  format: 2,
  ruleSetId,
  rules: rulesFor(ruleSetId),
  id: randomBytes(9).toString('base64url'),
  host: 0,
  members: [
    { session, name, ready: false, joined: Date.now() },
    ...Array.from({ length: roomConfig(ruleSetId).playerCount - 1 }, () => null),
  ],
  status: 'waiting',
  revision: 1,
  epoch: 0,
  reactions: {},
  scores: [],
  tableEventSchemaVersion: 2,
  tableEvents: [],
  nextTableEventId: 1,
  nextTableEventSequence: 1,
  remainingMs: null,
});

const practiceBotSession = (seat: number) => `practice-bot-${seat}`;
// Pin unversioned practice slots to the strategy used by the previous restore path.
const legacyPracticeBotVersion = '1.0.1';
// HZ1 initially used the Nanjing room tag for its simple adjacency policy.
const legacyHongBotVersion = '2.0';
const currentBotVersion = (id: RoomRuleSetId) =>
  id === 'hongzhong' ? hongYuque.version : defaultRoomBotVersion;
const botAt = (room: SavedRoom, seat: number) => {
  const version = room.members[seat]?.botVersion;
  return version === undefined ? undefined : getRoomBot(version);
};
export const hasRoomBots = (room: SavedRoom): boolean =>
  room.members.some((member) => member?.botVersion !== undefined);

export const botRoomEvents = ['room:add-bot', 'room:remove-bot', 'room:fill-bots'] as const;
type BotRoomEvent = (typeof botRoomEvents)[number];
export const isBotRoomEvent = (event: RoomEvent | undefined): event is BotRoomEvent =>
  botRoomEvents.some((candidate) => candidate === event);

export function validBotFields(value: Record<string, unknown>, event?: RoomEvent): boolean {
  const singleSeat = event === 'room:add-bot' || event === 'room:remove-bot';
  return (
    (singleSeat ? isSeat(value.seat) : !Object.hasOwn(value, 'seat')) &&
    (!Object.hasOwn(value, 'botVersion') ||
      ((event === 'room:add-bot' || event === 'room:fill-bots') &&
        typeof value.botVersion === 'string' &&
        (value.botVersion === hongYuque.version || !!getRoomBot(value.botVersion))))
  );
}

export function manageRoomBots(
  room: SavedRoom,
  event: BotRoomEvent,
  command: RoomCommand,
  actor: number,
  online: Set<string>,
): { code: string; message: string } | undefined {
  if (actor !== room.host || !isHuman(room.members[actor] ?? null))
    return { code: 'FORBIDDEN', message: '只有房主可以管理人机' };
  if (roomRuleSet(room) === 'nanjing-open-duo' || room.status !== 'waiting')
    return { code: 'INVALID_STATE', message: '只能在四人好友房开局前管理人机' };
  const { seat } = command;
  if (event !== 'room:fill-bots' && !isSeat(seat))
    return { code: 'BAD_REQUEST', message: '座位无效' };
  if (event === 'room:remove-bot') {
    if (!room.members[seat!]?.botVersion)
      return { code: 'SEAT_UNAVAILABLE', message: '该座位没有人机' };
    room.members[seat!] = null;
  } else {
    const botVersion = currentBotVersion(roomRuleSet(room));
    if (command.botVersion !== undefined && command.botVersion !== botVersion)
      return { code: 'BAD_REQUEST', message: '该人机版本未开放' };
    if (event === 'room:add-bot') {
      if (room.members[seat!] !== null)
        return { code: 'SEAT_UNAVAILABLE', message: '该座位已有人入座' };
      room.members[seat!] = { botVersion };
    } else {
      if (room.members.every(Boolean)) return { code: 'ROOM_FULL', message: '房间已满' };
      room.members = room.members.map((member) => member ?? { botVersion });
    }
    room.ruleSetId ??= 'nanjing-open';
    room.format = 2;
  }
  startWhenReady(room, online);
}

/** Returns whether the last human has left a mixed room that may now be deleted. */
export function leaveRoomSeat(room: SavedRoom, seat: number): boolean {
  room.members[seat] = null;
  const remaining = room.members
    .flatMap((member, index) => (isHuman(member) ? [{ member, index }] : []))
    .sort((a, b) => a.member.joined - b.member.joined);
  if (seat === room.host) room.host = remaining[0]?.index ?? 0;
  return remaining.length === 0 && hasRoomBots(room);
}

function upgradeWaitingHongBots(room: SavedRoom): void {
  if (room.ruleSetId !== 'hongzhong' || room.status !== 'waiting') return;
  room.members = room.members.map((member) =>
    member?.botVersion === legacyHongBotVersion ? { botVersion: hongYuque.version } : member,
  );
}

export function rematch(room: SavedRoom): void {
  room.status = 'waiting';
  upgradeWaitingHongBots(room);
  room.match = undefined;
  delete room.hongzhong;
  room.reactions = {};
  room.scores = [];
  room.tableEvents = [];
  room.nextHandReady = [];
  room.remainingMs = null;
  delete room.practiceTurnAt;
  delete room.botPengPlans;
  room.epoch++;
  for (const member of room.members) if (isHuman(member)) member.ready = false;
}

export function endRoom(room: SavedRoom): void {
  room.status = 'ended';
  room.remainingMs = null;
  room.nextHandReady = [];
  delete room.practiceTurnAt;
  delete room.botPengPlans;
  room.epoch++;
}
export class TableEventArchiveError extends Error {
  constructor(
    readonly kind: 'missing' | 'corrupt' | 'unsupported',
    detail: string,
  ) {
    super(`牌桌事件存档兼容性错误：${detail}`);
  }
}

export class RoomModeArchiveError extends Error {
  constructor() {
    super('房间玩法存档不兼容或已损坏');
  }
}

function roomRuleSet(room: SavedRoom): RoomRuleSetId {
  const id = room.ruleSetId ?? (room.format === 1 ? 'nanjing-open' : undefined);
  if (id !== 'hongzhong' && !isRuleSetId(id)) throw new RoomModeArchiveError();
  return id;
}

function validateRoomMode(room: SavedRoom, id: RoomRuleSetId): void {
  const count = roomConfig(id).playerCount;
  const validIndex = (value: unknown): value is number =>
    Number.isInteger(value) && Number(value) >= 0 && Number(value) < count;
  if (
    (room.practiceTurnAt !== undefined && !isPositiveSafeInteger(room.practiceTurnAt)) ||
    (room.format !== 1 && room.format !== 2) ||
    (room.format === 1 && id !== 'nanjing-open') ||
    (room.rules !== rulesFor(id) &&
      !(id === 'hongzhong' && room.rules === 'HZ1') &&
      room.rules !== 'V1.0.16' &&
      room.rules !== 'V1.0.15' &&
      (id === 'nanjing-open-duo'
        ? room.rules !== 'V1.0.12' && room.rules !== 'V1.0.13'
        : !['V1.0.8', 'V1.0.9', 'V1.0.10', 'V1.0.11'].includes(room.rules))) ||
    !Array.isArray(room.members) ||
    room.members.length !== count ||
    !validIndex(room.host) ||
    (room.nextHandReady !== undefined &&
      (!Array.isArray(room.nextHandReady) ||
        new Set(room.nextHandReady).size !== room.nextHandReady.length ||
        room.nextHandReady.some((seat) => !validIndex(seat))))
  )
    throw new RoomModeArchiveError();
  const members = room.members.filter((member) => member !== null);
  if (
    room.botPengPlans !== undefined &&
    (!isRecord(room.botPengPlans) ||
      Object.entries(room.botPengPlans).some(
        ([seat, plan]) =>
          !validIndex(Number(seat)) ||
          String(Number(seat)) !== seat ||
          !('turns' in (botAt(room, Number(seat)) ?? {})) ||
          !isRecord(plan) ||
          !hasOnlyKeys(plan, ['playerIndex', 'claimedTileId', 'tileId']) ||
          plan.playerIndex !== Number(seat) ||
          typeof plan.claimedTileId !== 'string' ||
          typeof plan.tileId !== 'string',
      ))
  )
    throw new RoomModeArchiveError();
  if (
    members.some((member) => {
      if (!isRecord(member)) return true;
      if (Object.hasOwn(member, 'botVersion'))
        return (
          id === 'nanjing-open-duo' ||
          room.format !== 2 ||
          !hasOnlyKeys(member, ['botVersion']) ||
          typeof member.botVersion !== 'string' ||
          (id === 'hongzhong'
            ? member.botVersion !== hongYuque.version && member.botVersion !== legacyHongBotVersion
            : !getRoomBot(member.botVersion))
        );
      return (
        typeof member.session !== 'string' ||
        !member.session ||
        typeof member.name !== 'string' ||
        typeof member.ready !== 'boolean' ||
        !Number.isFinite(member.joined)
      );
    })
  )
    throw new RoomModeArchiveError();
  const humans = members.filter(isHuman);
  if (
    new Set(humans.map((member) => member.session)).size !== humans.length ||
    (!room.practice && hasRoomBots(room) && !isHuman(room.members[room.host]!)) ||
    (!room.practice && !hasRoomBots(room) && room.practiceTurnAt !== undefined)
  )
    throw new RoomModeArchiveError();
  if (
    room.practice !== undefined &&
    (room.practice !== true ||
      id !== 'nanjing-open' ||
      room.format !== 2 ||
      room.host !== 0 ||
      room.status === 'waiting' ||
      (room.members[0] !== null && !isHuman(room.members[0]!)) ||
      (room.status === 'playing' && !room.members[0]) ||
      room.members
        .slice(1)
        .some(
          (member, index) =>
            !member?.botVersion &&
            (!isHuman(member) || member.session !== practiceBotSession(index + 1)),
        ))
  )
    throw new RoomModeArchiveError();
  if (id === 'hongzhong') {
    if (
      (room.rules !== 'HZ1' && room.rules !== 'HZ2') ||
      room.match ||
      room.botPengPlans ||
      !validHongRoom(room)
    )
      throw new RoomModeArchiveError();
    return;
  }
  if (room.hongzhong) throw new RoomModeArchiveError();
  if (room.match) {
    const match = room.match;
    const hand = match.currentHand;
    if (
      !hand ||
      match.ruleSetId !== id ||
      hand.ruleSetId !== id ||
      match.totalEffectiveDealerTurns !== roomConfig(id).totalEffectiveDealerTurns ||
      !Number.isInteger(match.effectiveDealerTurn) ||
      match.effectiveDealerTurn < 1 ||
      match.effectiveDealerTurn > match.totalEffectiveDealerTurns ||
      !validIndex(match.dealerIndex) ||
      !validIndex(hand.dealerIndex) ||
      !validIndex(hand.currentPlayerIndex) ||
      !Array.isArray(hand.players) ||
      hand.players.length !== count ||
      !Array.isArray(match.cumulativeScores) ||
      match.cumulativeScores.length !== count ||
      !match.cumulativeScores.every(Number.isSafeInteger)
    )
      throw new RoomModeArchiveError();
    if (id === 'nanjing-open-duo') {
      if (
        hand.legacyThreeMouth ||
        !Array.isArray(hand.threeMouthState) ||
        hand.threeMouthState.length !== count ||
        !hand.handProgressFacts ||
        hand.handProgressFacts.followDiscardPenaltyCount !== 0 ||
        !Array.isArray(hand.pendingScoringEvents) ||
        hand.players.some(
          (player, index) =>
            !player ||
            player.id !== index ||
            !Array.isArray(player.melds) ||
            player.melds.some(
              (meld) =>
                meld.fromPlayerIndex !== undefined &&
                (!validIndex(meld.fromPlayerIndex) || meld.fromPlayerIndex === index),
            ),
        ) ||
        (hand.result !== undefined && !isValidHandResult(hand.result, count)) ||
        (hand.phase === 'ended' && !hand.result) ||
        hand.pendingScoringEvents.some(
          (event) => event.type === 'hu-resolved' && !isValidPendingHuScoringEvent(event, count),
        ) ||
        !Array.isArray(match.completedHands) ||
        match.completedHands.some(
          (summary) =>
            !validIndex(summary.dealerIndex) || !isValidHandResult(summary.result, count),
        )
      )
        throw new RoomModeArchiveError();
      if (
        !isRecord(room.reactions) ||
        Object.keys(room.reactions).some((seat) => !validIndex(Number(seat)))
      )
        throw new RoomModeArchiveError();
      const facts = hand.handProgressFacts;
      const factNames = [
        'successfulAnGangCount',
        'successfulMingOrBuGangCount',
        'flowerKongCount',
        'gangKaiCount',
        'packageSettlementCount',
        'selfDrawCount',
        'followDiscardPenaltyCount',
        'fourIdenticalDiscardsPenaltyCount',
        'fourWindsGatheredCount',
      ] as const;
      if (
        factNames.some((key) => !Number.isSafeInteger(facts[key]) || facts[key] < 0) ||
        match.cumulativeScores.reduce((sum, score) => sum + score, 0) !== 2000 ||
        hand.threeMouthState.some(
          (mouth, seat) =>
            !mouth ||
            (mouth.status === 'active'
              ? !validIndex(mouth.payerPlayerIndex) || mouth.payerPlayerIndex === seat
              : mouth.status === 'tracking'
                ? ![0, 1, 2].includes(mouth.mouthCount) ||
                  (mouth.lockedPayerPlayerIndex !== null &&
                    (!validIndex(mouth.lockedPayerPlayerIndex) ||
                      mouth.lockedPayerPlayerIndex === seat))
                : mouth.status !== 'invalid'),
        )
      )
        throw new RoomModeArchiveError();
      const validTransfers = (transfers: ScoreLine['transfers']) =>
        Array.isArray(transfers) &&
        transfers.length === 1 &&
        transfers.every(
          (transfer) =>
            transfer &&
            validIndex(transfer.from) &&
            validIndex(transfer.to) &&
            transfer.from !== transfer.to &&
            Number.isSafeInteger(transfer.amount) &&
            transfer.amount > 0,
        );
      if (
        !Array.isArray(room.scores) ||
        room.scores.some(
          (score) =>
            !score ||
            !validTransfers(score.transfers) ||
            (score.calculation &&
              (score.calculation.payments !== 1 ||
                score.calculation.perPayment !== score.transfers[0]!.amount ||
                score.calculation.total !== score.transfers[0]!.amount)),
        ) ||
        hand.pendingScoringEvents.some(
          (event) =>
            !event ||
            !Array.isArray(event.transfers) ||
            !validTransfers(
              event.transfers.map((transfer: ScoreTransfer) => ({
                from: transfer?.fromPlayerIndex,
                to: transfer?.toPlayerIndex,
                amount: transfer?.amount,
              })),
            ) ||
            (event.type === 'special-discard' &&
              event.source !== 'four-identical-discards' &&
              event.source !== 'four-winds-gathered') ||
            (event.type === 'package-resolved' && !isValidHandResult(event.result, count)),
        )
      )
        throw new RoomModeArchiveError();
    }
  }
}

function validateEventMode(event: TableEvent, playerCount: number): void {
  const raw = event as unknown as Record<string, unknown>;
  const seats = ['seat', 'dealer', 'fromSeat', 'responsibleSeat'].flatMap((key) =>
    raw[key] == null ? [] : [raw[key]],
  );
  if (Array.isArray(raw.winnerSeats)) seats.push(...raw.winnerSeats);
  if (Array.isArray(raw.changes)) seats.push(...raw.changes.map((change) => change.seat));
  if (
    seats.some(
      (seat) => !Number.isInteger(seat) || Number(seat) < 0 || Number(seat) >= playerCount,
    ) ||
    (playerCount === 2 &&
      event.type === 'special-rule-confirmed' &&
      event.rule === 'follow-discard')
  )
    throw new RoomModeArchiveError();
}

export function roomForSave(room: SavedRoom): SavedRoom {
  return { ...restoreRoomRules({ ...room }), format: 2 };
}
type TableEventInput = TableEvent extends infer Event
  ? Event extends TableEvent
    ? Omit<Event, 'id' | 'sequence'>
    : never
  : never;
const tableEventTypes = new Set<TableEvent['type']>([
  'hand-started',
  'tile-drawn',
  'tile-discarded',
  'flower-replaced',
  'peng',
  'ming-gang',
  'an-gang',
  'bu-gang',
  'hu',
  'draw',
  'score-changed',
  'special-rule-confirmed',
  'mouth-locked',
  'hand-settled',
]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isPositiveSafeInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;
const isSeat = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= 0 && Number(value) < 4;
const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
function parsePublicTile(value: unknown): { family: string; label: string } | null {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['family', 'label']) ||
    typeof value.family !== 'string' ||
    typeof value.label !== 'string'
  )
    return null;
  return { family: value.family, label: value.label };
}
function parseScoreChanges(value: unknown): TableScoreChange[] | null {
  if (!Array.isArray(value)) return null;
  const changes: TableScoreChange[] = [];
  for (const change of value) {
    if (
      !isRecord(change) ||
      !hasOnlyKeys(change, ['seat', 'delta']) ||
      !isSeat(change.seat) ||
      !Number.isSafeInteger(change.delta) ||
      changes.some(({ seat }) => seat === change.seat)
    )
      return null;
    changes.push({ seat: change.seat, delta: Number(change.delta) });
  }
  return changes;
}
function parseSeats(value: unknown, allowEmpty = false): number[] | null {
  if (
    !Array.isArray(value) ||
    (!allowEmpty && value.length === 0) ||
    value.some((seat) => !isSeat(seat)) ||
    new Set(value).size !== value.length
  )
    return null;
  return [...value] as number[];
}
function invalidTableEvent(): never {
  throw new TableEventArchiveError('corrupt', '事件字段损坏');
}
function parseTableEvent(value: unknown): TableEvent {
  if (
    !isRecord(value) ||
    !isPositiveSafeInteger(value.id) ||
    !isPositiveSafeInteger(value.sequence) ||
    !isPositiveSafeInteger(value.hand) ||
    typeof value.type !== 'string' ||
    !tableEventTypes.has(value.type as TableEvent['type'])
  )
    return invalidTableEvent();
  const base = { id: value.id, sequence: value.sequence, hand: value.hand };
  switch (value.type) {
    case 'special-rule-confirmed':
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'rule', 'seat']) ||
        !isSeat(value.seat) ||
        (value.rule !== 'flower-kong' &&
          value.rule !== 'four-winds-gathered' &&
          value.rule !== 'follow-discard' &&
          value.rule !== 'three-pure')
      )
        return invalidTableEvent();
      return { ...base, type: value.type, rule: value.rule, seat: value.seat };
    case 'mouth-locked':
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'mouths']) ||
        !isSeat(value.seat) ||
        !isSeat(value.fromSeat) ||
        value.seat === value.fromSeat ||
        (value.mouths !== 2 && value.mouths !== 3)
      )
        return invalidTableEvent();
      return {
        ...base,
        type: value.type,
        seat: value.seat,
        fromSeat: value.fromSeat,
        mouths: value.mouths,
      };
    case 'hand-started':
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'dealer']) ||
        !isSeat(value.dealer)
      )
        return invalidTableEvent();
      return { ...base, type: value.type, dealer: value.dealer };
    case 'tile-drawn':
      if (!hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat']) || !isSeat(value.seat))
        return invalidTableEvent();
      return { ...base, type: value.type, seat: value.seat };
    case 'tile-discarded': {
      const tile = parsePublicTile(value.tile);
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat', 'tile']) ||
        !isSeat(value.seat) ||
        !tile
      )
        return invalidTableEvent();
      return { ...base, type: value.type, seat: value.seat, tile };
    }
    case 'flower-replaced': {
      const flower = parsePublicTile(value.flower);
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat', 'flower']) ||
        !isSeat(value.seat) ||
        !flower
      )
        return invalidTableEvent();
      return { ...base, type: value.type, seat: value.seat, flower };
    }
    case 'peng':
    case 'ming-gang':
    case 'bu-gang': {
      const tile = parsePublicTile(value.tile);
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'tile']) ||
        !isSeat(value.seat) ||
        !isSeat(value.fromSeat) ||
        value.seat === value.fromSeat ||
        !tile
      )
        return invalidTableEvent();
      return { ...base, type: value.type, seat: value.seat, fromSeat: value.fromSeat, tile };
    }
    case 'an-gang': {
      const tile = parsePublicTile(value.tile);
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'seat', 'tile']) ||
        !isSeat(value.seat) ||
        !tile
      )
        return invalidTableEvent();
      return { ...base, type: value.type, seat: value.seat, tile };
    }
    case 'hu': {
      const winnerSeats = parseSeats(value.winnerSeats);
      const keys = ['id', 'sequence', 'type', 'hand', 'winnerSeats', 'fromSeat', 'summary'];
      if (Object.hasOwn(value, 'responsibleSeat')) keys.push('responsibleSeat');
      if (
        !hasOnlyKeys(value, keys) ||
        !winnerSeats ||
        !(value.fromSeat === null || isSeat(value.fromSeat)) ||
        (Object.hasOwn(value, 'responsibleSeat') && !isSeat(value.responsibleSeat)) ||
        typeof value.summary !== 'string'
      )
        return invalidTableEvent();
      return {
        ...base,
        type: value.type,
        winnerSeats,
        fromSeat: value.fromSeat,
        ...(Object.hasOwn(value, 'responsibleSeat')
          ? { responsibleSeat: value.responsibleSeat as number }
          : {}),
        summary: value.summary,
      };
    }
    case 'draw':
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'summary']) ||
        typeof value.summary !== 'string'
      )
        return invalidTableEvent();
      return { ...base, type: value.type, summary: value.summary };
    case 'score-changed': {
      const changes = parseScoreChanges(value.changes);
      if (
        !hasOnlyKeys(value, ['id', 'sequence', 'type', 'hand', 'changes', 'reason']) ||
        !changes ||
        changes.length === 0 ||
        typeof value.reason !== 'string'
      )
        return invalidTableEvent();
      return { ...base, type: value.type, changes, reason: value.reason };
    }
    case 'hand-settled': {
      const winnerSeats = parseSeats(value.winnerSeats, value.result === 'draw');
      const changes = parseScoreChanges(value.changes);
      if (
        !hasOnlyKeys(value, [
          'id',
          'sequence',
          'type',
          'hand',
          'result',
          'winnerSeats',
          'changes',
          'summary',
        ]) ||
        (value.result !== 'hu' && value.result !== 'draw') ||
        !winnerSeats ||
        (value.result === 'draw' ? winnerSeats.length !== 0 : winnerSeats.length === 0) ||
        !changes ||
        typeof value.summary !== 'string'
      )
        return invalidTableEvent();
      return {
        ...base,
        type: value.type,
        result: value.result,
        winnerSeats,
        changes,
        summary: value.summary,
      };
    }
  }
  return invalidTableEvent();
}
function restoreTableEvents(room: Record<string, unknown>, playerCount = 4): void {
  const fields = [
    'tableEventSchemaVersion',
    'tableEvents',
    'nextTableEventId',
    'nextTableEventSequence',
  ] as const;
  const present = fields.map((field) => Object.hasOwn(room, field));
  if (present.every((value) => !value)) {
    room.tableEventSchemaVersion = 1;
    room.tableEvents = [];
    room.nextTableEventId = 1;
    room.nextTableEventSequence = 1;
    return;
  }
  if (!present[0]) throw new TableEventArchiveError('missing', '版本标记缺失但事件字段存在');
  if (room.tableEventSchemaVersion !== 1 && room.tableEventSchemaVersion !== 2)
    throw new TableEventArchiveError('unsupported', '不支持的事件存档版本');
  if (!present[1]) {
    if (
      present[2] &&
      present[3] &&
      isPositiveSafeInteger(room.nextTableEventId) &&
      isPositiveSafeInteger(room.nextTableEventSequence)
    )
      throw new TableEventArchiveError('missing', '事件历史字段缺失');
    throw new TableEventArchiveError(
      present[2] && present[3] ? 'corrupt' : 'missing',
      '事件历史或计数器字段不完整',
    );
  }
  if (!present[2] || !present[3]) throw new TableEventArchiveError('missing', '事件计数器字段缺失');
  if (
    !Array.isArray(room.tableEvents) ||
    !isPositiveSafeInteger(room.nextTableEventId) ||
    !isPositiveSafeInteger(room.nextTableEventSequence)
  )
    throw new TableEventArchiveError('corrupt', '事件历史或计数器字段损坏');
  const events = room.tableEvents.map(parseTableEvent);
  events.forEach((event) => validateEventMode(event, playerCount));
  if (
    room.tableEventSchemaVersion === 1 &&
    events.some((event) => event.type === 'special-rule-confirmed' || event.type === 'mouth-locked')
  )
    throw new TableEventArchiveError('corrupt', '版本 1 含新增事件类型');
  for (let index = 1; index < events.length; index++) {
    if (
      events[index]!.id <= events[index - 1]!.id ||
      events[index]!.sequence <= events[index - 1]!.sequence
    )
      throw new TableEventArchiveError('corrupt', '事件编号重复或顺序错误');
  }
  const last = events.at(-1);
  if (last && (room.nextTableEventId <= last.id || room.nextTableEventSequence <= last.sequence))
    throw new TableEventArchiveError('corrupt', '事件计数器与历史冲突');
  if (events.length > 100)
    console.warn(`牌桌事件历史超过 100 条，已裁剪 ${events.length - 100} 条旧记录`);
  room.tableEvents = events.slice(-100);
}
/** Upgrade rule metadata without rewriting history; preserve the V1.0.8 three-mouth flow. */
export function restoreRoomRules<T extends SavedRoom>(room: T): T {
  const ruleSetId = roomRuleSet(room);
  validateRoomMode(room, ruleSetId);
  upgradeWaitingHongBots(room);
  if (room.practice) {
    room.members = room.members.map((member, seat) =>
      seat > 0 && isHuman(member) ? { botVersion: legacyPracticeBotVersion } : member,
    );
    if (room.members[0]) delete room.practice;
  }
  restoreTableEvents(room as unknown as Record<string, unknown>, roomConfig(ruleSetId).playerCount);
  room.ruleSetId = ruleSetId;
  if (room.rules === 'HZ1' && room.hongzhong) {
    room.hongzhong = {
      ...room.hongzhong,
      scores: room.hongzhong.scores.map((score) => score - 1000),
    };
  }
  if (room.rules !== 'V1.0.8' && room.rules !== rulesFor(ruleSetId)) {
    const refresh = ruleSetId === 'nanjing-open' || room.rules !== 'V1.0.15';
    room.rules = rulesFor(ruleSetId);
    const hand = room.match?.currentHand;
    const window = hand?.reactionWindow;
    // Archived payments are final. Only replace offers in the still-open collection window.
    if (refresh && hand?.phase === 'playing' && window?.status === 'open') {
      const availableReactions = reactionOffers(hand, window);
      for (const { playerIndex: seat, responseTypes } of availableReactions) {
        const prior = window.availableReactions.find((a) => a.playerIndex === seat);
        const selected = room.reactions[seat];
        const implicitPass = prior?.responseTypes.length === 1 && prior.responseTypes[0] === 'pass';
        if (
          selected &&
          (!responseTypes.some((t) => t === selected) || (implicitPass && responseTypes.length > 1))
        )
          delete room.reactions[seat];
        if (room.botPengPlans && !responseTypes.includes('peng')) delete room.botPengPlans[seat];
      }
      hand.reactionWindow = { ...window, availableReactions };
    }
  }
  if (room.rules === 'V1.0.8' && room.match) {
    room.match = {
      ...room.match,
      currentHand: {
        ...room.match.currentHand,
        legacyThreeMouth: true,
        threeMouthState: createGame().threeMouthState,
      },
    };
  }
  return room;
}
export function appendTableEvents(
  room: SavedRoom,
  inputs: readonly TableEventInput[],
): TableEvent[] {
  if (
    !isPositiveSafeInteger(room.nextTableEventId) ||
    !isPositiveSafeInteger(room.nextTableEventSequence) ||
    room.nextTableEventId + inputs.length > Number.MAX_SAFE_INTEGER ||
    room.nextTableEventSequence + inputs.length > Number.MAX_SAFE_INTEGER
  )
    throw new Error('牌桌事件编号已达到安全上限');
  const appended = inputs.map((input, index) =>
    parseTableEvent({
      ...input,
      id: room.nextTableEventId + index,
      sequence: room.nextTableEventSequence + index,
    }),
  );
  appended.forEach((event) => validateEventMode(event, roomConfig(roomRuleSet(room)).playerCount));
  room.nextTableEventId += appended.length;
  room.nextTableEventSequence += appended.length;
  if (appended.length) room.tableEventSchemaVersion = 2;
  room.tableEvents = [...room.tableEvents, ...appended].slice(-100);
  return appended;
}
function publicTableEvent(event: TableEvent): TableEvent {
  const keysByType: Record<TableEvent['type'], string[]> = {
    'hand-started': ['id', 'sequence', 'type', 'hand', 'dealer'],
    'tile-drawn': ['id', 'sequence', 'type', 'hand', 'seat'],
    'tile-discarded': ['id', 'sequence', 'type', 'hand', 'seat', 'tile'],
    'flower-replaced': ['id', 'sequence', 'type', 'hand', 'seat', 'flower'],
    peng: ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'tile'],
    'ming-gang': ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'tile'],
    'an-gang': ['id', 'sequence', 'type', 'hand', 'seat', 'tile'],
    'bu-gang': ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'tile'],
    hu: ['id', 'sequence', 'type', 'hand', 'winnerSeats', 'fromSeat', 'summary'],
    draw: ['id', 'sequence', 'type', 'hand', 'summary'],
    'score-changed': ['id', 'sequence', 'type', 'hand', 'changes', 'reason'],
    'special-rule-confirmed': ['id', 'sequence', 'type', 'hand', 'rule', 'seat'],
    'mouth-locked': ['id', 'sequence', 'type', 'hand', 'seat', 'fromSeat', 'mouths'],
    'hand-settled': [
      'id',
      'sequence',
      'type',
      'hand',
      'result',
      'winnerSeats',
      'changes',
      'summary',
    ],
  };
  const source = event as unknown as Record<string, unknown>;
  const keys = [...keysByType[event.type]];
  if (event.type === 'hu' && Object.hasOwn(event, 'responsibleSeat')) keys.push('responsibleSeat');
  const projected = Object.fromEntries(keys.map((key) => [key, source[key]]));
  if (isRecord(projected.tile))
    projected.tile = { family: projected.tile.family, label: projected.tile.label };
  if (isRecord(projected.flower))
    projected.flower = { family: projected.flower.family, label: projected.flower.label };
  if (Array.isArray(projected.winnerSeats)) projected.winnerSeats = [...projected.winnerSeats];
  if (Array.isArray(projected.changes))
    projected.changes = projected.changes.map((change) =>
      isRecord(change) ? { seat: change.seat, delta: change.delta } : change,
    );
  return parseTableEvent(projected);
}
const names: Record<string, string> = {
  east: '东',
  south: '南',
  west: '西',
  north: '北',
  'red-center': '中',
  fortune: '发',
  'white-board': '白',
  plum: '梅',
  orchid: '兰',
  bamboo: '竹',
  chrysanthemum: '菊',
  spring: '春',
  summer: '夏',
  autumn: '秋',
  winter: '冬',
};
export function tileView(tile: Tile): TileView {
  return {
    id: tile.id,
    family: tile.category === 'number' ? tile.suit : tile.category,
    label:
      tile.category === 'number'
        ? String(tile.rank) + { wan: '万', tiao: '条', tong: '筒' }[tile.suit]
        : (names[tile.category === 'wind' ? tile.wind : tile.flower] ?? '?'),
  };
}
export const faceLabel = (face: OrdinaryTileFace): string =>
  face.category === 'wind'
    ? names[face.wind]!
    : String(face.rank) + { wan: '万', tiao: '条', tong: '筒' }[face.suit];
export const paused = (room: SavedRoom, online: Set<string>): boolean =>
  room.status === 'playing' &&
  room.members.some((member) => !member || (isHuman(member) && !online.has(member.session)));

function publicTile(tile: Tile): { family: string; label: string } {
  const { family, label } = tileView(tile);
  return { family, label };
}

const publicFace = ({ family, label }: PublicTableTile): PublicTableTile => ({ family, label });

function publicScore(score: ScoreLine): PublicScoreLine {
  const { winningHand, ...line } = score;
  return {
    ...line,
    ...(winningHand
      ? {
          winningHand: {
            concealed: winningHand.concealed.map(publicFace),
            melds: winningHand.melds.map((meld) => ({
              kind: meld.kind,
              tiles: meld.tiles.map(publicFace),
            })),
            flowers: winningHand.flowers.map(publicFace),
            winningTile: publicFace(winningHand.winningTile),
          },
        }
      : {}),
  };
}

function drawnEvents(hand: number, seat: number, tiles: readonly Tile[]): TableEventInput[] {
  return tiles.flatMap((tile): TableEventInput[] => [
    { type: 'tile-drawn', hand, seat },
    ...(tile.category === 'flower'
      ? [{ type: 'flower-replaced' as const, hand, seat, flower: publicTile(tile) }]
      : []),
  ]);
}

function actionEvents(
  room: SavedRoom,
  before: GameState,
  after: GameState,
  action: GameAction,
): TableEventInput[] {
  const hand = room.match!.currentHandIndex + 1;
  if (action.type === 'START_GAME') {
    if (before.phase !== 'ready' || after.phase === 'ready') return [];
    const events: TableEventInput[] = [{ type: 'hand-started', hand, dealer: after.dealerIndex }];
    // The remaining wall identifies the actual head/tail consumption of this accepted deal.
    const headCount = before.wall.findIndex((tile) => tile.id === after.wall[0]?.id);
    if (headCount < 0) throw new Error('开手牌墙消耗无法确认');
    const initialIds = new Set(before.wall.slice(0, headCount).map((tile) => tile.id));
    for (let offset = 0; offset < after.players.length; offset++) {
      const seat = (after.dealerIndex + offset) % after.players.length;
      for (const flower of after.players[seat]!.flowers.filter((tile) => initialIds.has(tile.id)))
        events.push({ type: 'flower-replaced', hand, seat, flower: publicTile(flower) });
    }
    for (const tile of before.wall.slice(headCount + after.wall.length).reverse()) {
      const seat = after.players.findIndex((player) =>
        [...player.hand, ...player.flowers].some((held) => held.id === tile.id),
      );
      if (seat < 0) throw new Error('补花归属无法确认');
      events.push(...drawnEvents(hand, seat, [tile]));
    }
    return events;
  }
  if (action.type === 'DISCARD_TILE' || action.type === 'DISCARDED_TILE') {
    const discard = after.lastDiscard;
    if (!discard || discard.tileId !== action.tileId) throw new Error('弃牌结果无法确认');
    return [
      {
        type: 'tile-discarded',
        hand,
        seat: discard.fromPlayerIndex,
        tile: publicTile(discard.tile),
      },
    ];
  }
  if (action.type === 'DRAW_TILE') {
    const count = before.wall.length - after.wall.length;
    if (count === 0) return [];
    const tiles = [before.wall[0]!, ...before.wall.slice(before.wall.length - count + 1).reverse()];
    return drawnEvents(hand, before.currentPlayerIndex, tiles);
  }
  const events: TableEventInput[] = [];
  for (const [seat, player] of after.players.entries()) {
    const priorMelds = before.players[seat]!.melds;
    for (const meld of player.melds) {
      const previous = priorMelds.find((candidate) => candidate.id === meld.id);
      if (previous?.type === meld.type) continue;
      const tile = publicTile(meld.tiles[0]!);
      if (meld.type === 'an-gang') events.push({ type: 'an-gang', hand, seat, tile });
      else {
        if (meld.fromPlayerIndex === undefined) throw new Error('副露来源无法确认');
        events.push({ type: meld.type, hand, seat, fromSeat: meld.fromPlayerIndex, tile });
      }
      if (room.rules !== 'V1.0.8' && !after.legacyThreeMouth) {
        const prior = before.threeMouthState[seat]!;
        const current = after.threeMouthState[seat]!;
        if (current.status === 'active' && prior.status !== 'active')
          events.push({
            type: 'mouth-locked',
            hand,
            seat,
            fromSeat: current.payerPlayerIndex,
            mouths: 3,
          });
        else if (
          current.status === 'tracking' &&
          current.mouthCount === 2 &&
          current.lockedPayerPlayerIndex !== null &&
          !(
            prior.status === 'tracking' &&
            prior.mouthCount === 2 &&
            prior.lockedPayerPlayerIndex === current.lockedPayerPlayerIndex
          )
        )
          events.push({
            type: 'mouth-locked',
            hand,
            seat,
            fromSeat: current.lockedPayerPlayerIndex,
            mouths: 2,
          });
      }
      if (!previous && priorMelds.length === 2 && threePure(player.melds) !== null) {
        events.push({ type: 'special-rule-confirmed', hand, rule: 'three-pure', seat });
      }
      if (meld.type !== 'peng') {
        const count = before.wall.length - after.wall.length;
        events.push(...drawnEvents(hand, seat, count ? before.wall.slice(-count).reverse() : []));
      }
    }
  }
  return events;
}

function specialRuleEvents(hand: number, before: GameState, after: GameState): TableEventInput[] {
  return after.pendingScoringEvents
    .slice(before.pendingScoringEvents.length)
    .flatMap((event): TableEventInput[] => {
      if (event.type === 'flower-kong-created')
        return [
          { type: 'special-rule-confirmed', hand, rule: 'flower-kong', seat: event.playerIndex },
        ];
      if (event.type === 'special-discard' && event.source === 'four-winds-gathered')
        return [
          { type: 'special-rule-confirmed', hand, rule: event.source, seat: event.playerIndex },
        ];
      if (event.type === 'special-discard' && event.source === 'follow-discard')
        return [
          {
            type: 'special-rule-confirmed',
            hand,
            rule: event.source,
            seat: event.initiatorPlayerIndex,
          },
        ];
      return [];
    });
}

function scoreChanges(scores: readonly ScoreLine[], playerCount = 4): TableScoreChange[] {
  const deltas = Array<number>(playerCount).fill(0);
  for (const score of scores)
    for (const transfer of score.transfers) {
      deltas[transfer.from]! -= transfer.amount;
      deltas[transfer.to]! += transfer.amount;
    }
  return deltas.map((delta, seat) => ({ seat, delta }));
}

function handOutcome(game: GameState): { winnerSeats: number[]; summary: string } {
  const result = game.result;
  if (!result) throw new Error('本手结果尚未确认');
  if (result.type === 'draw') return { winnerSeats: [], summary: '牌墙耗尽，流局' };
  if (result.type === 'package')
    return {
      winnerSeats: [result.winnerPlayerIndex],
      summary: result.kind === 'three-pure' ? '三清胡牌' : '三嘴胡牌',
    };
  return {
    winnerSeats:
      result.source === 'self-draw'
        ? [result.winner.playerIndex]
        : result.winners.map((winner) => winner.playerIndex),
    summary: { 'self-draw': '自摸胡', discard: '点炮胡', 'rob-bu-gang': '抢补杠胡' }[result.source],
  };
}

function resultEvents(room: SavedRoom, before: GameState, after: GameState): TableEventInput[] {
  if (before.phase === 'ended' || after.phase !== 'ended') return [];
  const hand = room.match!.currentHandIndex + 1;
  const { winnerSeats, summary } = handOutcome(after);
  const result = after.result!;
  if (result.type === 'draw') return [{ type: 'draw', hand, summary }];
  const fromSeat =
    result.type === 'package'
      ? before.reactionWindow?.source === 'discard'
        ? before.reactionWindow.fromPlayerIndex
        : null
      : result.source === 'self-draw'
        ? null
        : (result.triggerPlayerIndex ?? result.payerPlayerIndex);
  return winnerSeats.map((seat): TableEventInput => {
    const score = after.pendingScoringEvents.find((event) =>
      event.type === 'hu-resolved'
        ? event.winnerPlayerIndex === seat
        : event.type === 'package-resolved' && event.result.winnerPlayerIndex === seat,
    );
    const payers = new Set(score?.transfers.map((transfer) => transfer.fromPlayerIndex));
    const responsibleSeat = payers.size === 1 ? [...payers][0] : undefined;
    return {
      type: 'hu',
      hand,
      winnerSeats: [seat],
      fromSeat,
      summary:
        score?.type === 'hu-resolved' && score.evaluation.structure.type === 'three-pure-forced'
          ? '三清胡牌'
          : summary,
      ...(responsibleSeat !== undefined && responsibleSeat !== fromSeat ? { responsibleSeat } : {}),
    };
  });
}

export function startWhenReady(room: SavedRoom, online: ReadonlySet<string>): boolean {
  if (
    room.status !== 'waiting' ||
    room.members.some(
      (member) => !member || (isHuman(member) && (!member.ready || !online.has(member.session))),
    )
  )
    return false;
  start(room);
  return true;
}

export function start(room: SavedRoom): void {
  const ruleSetId = roomRuleSet(room);
  for (const member of room.members) {
    if (member?.botVersion !== undefined) member.botVersion = currentBotVersion(ruleSetId);
  }
  room.rules = rulesFor(ruleSetId);
  if (ruleSetId !== 'hongzhong')
    room.match = createMatch({
      ruleSetId,
      dealerIndex: randomInt(roomConfig(ruleSetId).playerCount),
    });
  room.status = 'playing';
  room.scores = [];
  room.reactions = {};
  room.remainingMs = null;
  startHand(room);
}
function shuffle<T>(wall: T[]) {
  for (let i = wall.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [wall[i], wall[j]] = [wall[j]!, wall[i]!];
  }
  return wall;
}

function startHand(room: SavedRoom): void {
  room.nextHandReady = [];
  delete room.practiceTurnAt;
  delete room.botPengPlans;
  if (room.ruleSetId === 'hongzhong') {
    const dealer = room.hongzhong?.result?.dealer ?? randomInt(4);
    room.hongzhong = dealHong(shuffle(hongDeck()), dealer, room.hongzhong);
    appendTableEvents(room, [{ type: 'hand-started', dealer, hand: room.hongzhong.hand }]);
    room.epoch++;
    advance(room);
    return;
  }
  if (!room.match) return;
  // startCurrentHand settles internally; start the hand explicitly so audit snapshots are retained.
  const ready = room.match;
  const wall = shuffle([...ready.currentHand.wall]);
  const before = {
    ...ready.currentHand,
    wall,
    ...(room.rules === 'V1.0.8' ? { legacyThreeMouth: true } : {}),
  };
  const action = { type: 'START_GAME' } as const;
  const game = applyAction(before, action);
  if (game === before) throw new Error('开手未成立');
  room.match = { ...ready, status: 'playing', currentHandStatus: 'playing', currentHand: game };
  appendTableEvents(room, actionEvents(room, before, game, action));
  appendTableEvents(room, specialRuleEvents(ready.currentHandIndex + 1, before, game));
  appendTableEvents(room, resultEvents(room, before, game));
  settle(room);
  room.epoch++;
  advance(room);
}
function settle(room: SavedRoom): void {
  const match = room.match;
  if (!match) return;
  const settled = settlePendingScoringEvents(match);
  const scoreStart = room.scores.length;
  for (const event of match.currentHand.pendingScoringEvents) {
    room.scores.push({
      hand: match.currentHandIndex + 1,
      reason:
        event.type === 'hu-resolved'
          ? [
              event.threeMouthResolution ? 'three-mouth' : event.packageKind,
              event.source,
              ...event.evaluation.patterns,
            ]
              .filter(Boolean)
              .join('、')
          : event.type === 'package-resolved'
            ? event.result.kind + '、' + event.result.evaluation.patterns.join('、')
            : event.type === 'special-discard'
              ? event.source
              : event.type,
      transfers: event.transfers.map((t) => ({
        from: t.fromPlayerIndex,
        to: t.toPlayerIndex,
        amount: t.amount,
      })),
      calculation: explainNanjingScore(event, match.ruleSetId),
      ...(event.type === 'hu-resolved' && (event.threeMouthResolution || event.packageKind)
        ? {
            responsibility: {
              trigger:
                event.threeMouthResolution?.triggerPlayerIndex ??
                (event.source === 'self-draw' ? event.winnerPlayerIndex : event.payerPlayerIndex),
              payer: event.transfers[0]!.fromPlayerIndex,
            },
          }
        : {}),
      ...(event.type === 'hu-resolved'
        ? {
            winningHand: {
              concealed: match.currentHand.players[event.winnerPlayerIndex]!.hand.filter(
                (t) => t.id !== event.winningTile.id,
              )
                .map(tileView)
                .sort((a, b) => a.id.localeCompare(b.id)),
              winningTile: tileView(event.winningTile),
              melds: match.currentHand.players[event.winnerPlayerIndex]!.melds.map((m) => ({
                kind: m.type,
                tiles: m.tiles.map(tileView),
              })),
              flowers: match.currentHand.players[event.winnerPlayerIndex]!.flowers.map(tileView),
            },
          }
        : {}),
    });
  }
  room.match = settled;
  appendTableEvents(
    room,
    room.scores.slice(scoreStart).map((score) => ({
      type: 'score-changed',
      hand: score.hand,
      changes: scoreChanges([score], match.currentHand.players.length),
      reason: score.reason,
    })),
  );
}
export function apply(room: SavedRoom, action: GameAction): void {
  if (room.hongzhong) {
    recordHong(room, playHong(room.hongzhong, action));
    return;
  }
  if (!room.match) throw new Error('牌局尚未开始');
  const before = room.match.currentHand;
  const after = applyAction(before, action);
  if (after === before) throw new Error('该操作已失效或不合法');
  room.match = { ...room.match, currentHand: after };
  appendTableEvents(room, actionEvents(room, before, after, action));
  appendTableEvents(room, specialRuleEvents(room.match.currentHandIndex + 1, before, after));
  appendTableEvents(room, resultEvents(room, before, after));
  settle(room);
}

const hongTiles = new Map(hongDeck().map((t) => [t.id, t]));
function validHongTile(tile: HongTile) {
  const original = hongTiles.get(tile?.id);
  if (!original) return false;
  return tile.category === 'number'
    ? original.category === 'number' && original.rank === tile.rank && original.suit === tile.suit
    : original.category === 'flower' && tile.category === 'flower' && tile.flower === 'red-center';
}

function validHongWindow(game: HongGame, reactions: SavedRoom['reactions']) {
  const window = game.window;
  if (!window) return Object.keys(reactions).length === 0;
  const { source, tile, offers } = window;
  if (!validHongTile(tile) || tile.category !== 'number' || !isRecord(offers)) return false;
  if (source === 'discard') {
    if (game.drawn || game.players[game.current]!.discards.at(-1)?.id !== tile.id) return false;
  } else if (source === 'bu-gang') {
    const player = game.players[game.current]!;
    if (
      !player.hand.some((t) => t.id === tile.id) ||
      !hongActions({ ...game, window: undefined }, game.current).some(
        (action) =>
          action.type === 'DECLARE_BU_GANG' && action.meldId === tile.suit + '-' + tile.rank,
      )
    )
      return false;
  } else return false;
  const expected = hongOffers(game, tile, source);
  const seats = Object.keys(expected);
  return (
    seats.length > 0 &&
    hasOnlyKeys(offers, seats) &&
    seats.every(
      (seat) =>
        Array.isArray(offers[Number(seat)]) &&
        offers[Number(seat)]!.join(',') === expected[Number(seat)]!.join(','),
    ) &&
    Object.entries(reactions).every(
      ([seat, response]) =>
        seats.includes(seat) && expected[Number(seat)]!.some((r) => r === response),
    )
  );
}

function validHongRoom(room: SavedRoom) {
  const game = room.hongzhong;
  if (!game) return room.status === 'waiting';
  if (
    room.status === 'waiting' ||
    !isRecord(room.reactions) ||
    !Array.isArray(room.scores) ||
    !['initial', 'wall', 'tail', 'peng'].includes(game.source) ||
    !isSeat(game.dealer) ||
    !isSeat(game.current) ||
    !isPositiveSafeInteger(game.hand) ||
    game.hand > 16 ||
    !Array.isArray(game.players) ||
    game.players.length !== 4 ||
    !Array.isArray(game.wall) ||
    !Array.isArray(game.scores) ||
    game.scores.length !== 4 ||
    !game.scores.every(Number.isSafeInteger) ||
    (room.rules === 'HZ1' && !game.scores.every((score) => Number.isSafeInteger(score - 1000))) ||
    game.scores.reduce((a, b) => a + b, 0) !== (room.rules === 'HZ1' ? 4000 : 0)
  )
    return false;
  if (
    game.result &&
    (!isSeat(game.result.dealer) || !parseSeats(game.result.winners, true) || game.window)
  )
    return false;
  if (room.status === 'completed' && (!game.result || game.hand !== 16)) return false;
  if (room.status === 'playing' && Boolean(game.result) !== (room.remainingMs !== null))
    return false;
  const tiles = [...game.wall];
  for (const [seat, player] of game.players.entries()) {
    if (
      !player ||
      !Array.isArray(player.hand) ||
      !Array.isArray(player.discards) ||
      !Array.isArray(player.melds) ||
      !Array.isArray(player.passedKongs) ||
      !player.passedKongs.every(
        (face) => typeof face === 'string' && /^(wan|tiao|tong)-[1-9]$/.test(face),
      ) ||
      !player.discards.every((tile) => tile?.category === 'number') ||
      typeof player.passedHu !== 'boolean' ||
      player.melds.length > 4
    )
      return false;
    const hasTurn = seat === game.current && (game.drawn || (!game.window && !game.result));
    if (player.hand.length + 3 * player.melds.length !== (hasTurn ? 14 : 13)) return false;
    tiles.push(...player.hand, ...player.discards);
    for (const meld of player.melds) {
      if (
        !Array.isArray(meld?.tiles) ||
        !['peng', 'ming-gang', 'bu-gang', 'an-gang'].includes(meld.type) ||
        meld.tiles.length !== (meld.type === 'peng' ? 3 : 4) ||
        !meld.tiles.every(
          (tile) =>
            tile?.category === 'number' &&
            tile.suit === meld.tiles[0]!.suit &&
            tile.rank === meld.tiles[0]!.rank,
        ) ||
        (meld.type !== 'an-gang' &&
          (!isSeat(meld.from) ||
            meld.from === seat ||
            !meld.tiles.some((tile) => tile.id === meld.claimed)))
      )
        return false;
      tiles.push(...meld.tiles);
    }
  }
  const codes = room.scores
    .filter((s) => s.hand === game.hand)
    .reduce((sum, s) => sum + (s.codes?.length ?? 0), 0);
  if (tiles.length + codes !== 112 || new Set(tiles.map((t) => t?.id)).size !== tiles.length)
    return false;
  if (!tiles.every(validHongTile)) return false;
  if (
    game.drawn &&
    (!validHongTile(game.drawn) || game.players[game.current]!.hand.at(-1)?.id !== game.drawn.id)
  )
    return false;
  if (
    game.lastDiscard &&
    (!validHongTile(game.lastDiscard) ||
      !game.players.some((player) => player.discards.at(-1)?.id === game.lastDiscard?.id))
  )
    return false;
  return validHongWindow(game, room.reactions);
}

function compareHandTiles(a: Tile, b: Tile) {
  const order = (tile: Tile) => {
    if (tile.category === 'flower') return 50;
    if (tile.category === 'wind') return 40 + ['east', 'south', 'west', 'north'].indexOf(tile.wind);
    return ['wan', 'tiao', 'tong'].indexOf(tile.suit) * 10 + tile.rank;
  };
  return order(a) - order(b) || a.id.localeCompare(b.id);
}

function hongPlayerView(game: HongGame, seat: number, self: boolean) {
  const player = game.players[seat]!;
  const drawn = game.current === seat ? game.drawn : undefined;
  return {
    handCount: player.hand.length,
    ...(self
      ? {
          hand: player.hand.slice().sort(compareHandTiles).map(tileView),
          drawnTileId: drawn?.id,
        }
      : drawn && game.source !== 'initial' && !game.result && !game.window
        ? { hasDrawnTile: true as const }
        : {}),
    flowers: [],
    diHu: false,
    score: game.scores[seat]!,
    discards: player.discards.map(tileView),
    melds: player.melds.map((m) => ({
      kind: m.type,
      tiles: m.tiles.map(publicTile),
      ...(m.claimed
        ? { claimedTileIndex: m.tiles.findIndex((t) => t.id === m.claimed), fromSeat: m.from }
        : {}),
    })),
  };
}

function hongScoreLine(game: HongGame, event: HongScore): ScoreLine {
  const { seat, amount, payers, win, codes, reason } = event;
  const player = game.players[seat]!;
  const scoredCodes = amount / 10 - 1;
  const codePoints = Boolean(codes?.length);
  const hits = codes?.filter(isHongCodeHit).length;
  return {
    hand: game.hand,
    reason,
    transfers: payers.map((from) => ({ from, to: seat, amount })),
    ...(codes?.length
      ? { codes: codes.map((tile) => ({ ...publicTile(tile), hit: isHongCodeHit(tile) })) }
      : {}),
    calculation: {
      ...(win ? { winner: seat } : {}),
      terms: codePoints
        ? [
            { label: '底分', points: 10 },
            {
              label: hits === 0 && scoredCodes === 6 ? '全空按 6 马计分' : '中马 × ' + scoredCodes,
              points: scoredCodes * 10,
            },
          ]
        : [],
      factors: [],
      formula: codePoints
        ? '10 + ' + scoredCodes + ' × 10 = ' + amount
        : amount + ' × ' + payers.length + ' = ' + amount * payers.length,
      perPayment: amount,
      payments: payers.length,
      total: amount * payers.length,
    },
    ...(win
      ? {
          winningHand: {
            concealed: player.hand
              .filter((t) => t.id !== win.id)
              .sort(compareHandTiles)
              .map(tileView),
            winningTile: tileView(win),
            flowers: [],
            melds: player.melds.map((m) => ({ kind: m.type, tiles: m.tiles.map(tileView) })),
          },
        }
      : {}),
  };
}

function recordHong(room: SavedRoom, events: HongEvent[]) {
  const game = room.hongzhong!;
  const hand = game.hand;
  const updates: TableEventInput[] = [];
  for (const event of events) {
    if (event.type === 'score') {
      const score = hongScoreLine(game, event);
      room.scores.push(score);
      updates.push({
        type: 'score-changed',
        hand,
        reason: event.win
          ? game.result?.from === null
            ? 'self-draw'
            : game.result?.summary === '抢补杠胡'
              ? 'rob-bu-gang'
              : 'discard'
          : score.reason,
        changes: scoreChanges([score]),
      });
    } else if (event.type === 'tile-drawn') updates.push({ hand, ...event });
    else updates.push({ hand, ...event, tile: publicTile(event.tile) });
  }
  if (game.result) {
    const { winners: winnerSeats, from: fromSeat, summary } = game.result;
    if (winnerSeats.length) updates.push({ type: 'hu', hand, winnerSeats, fromSeat, summary });
    else updates.push({ type: 'draw', hand, summary });
    updates.push({
      type: 'hand-settled',
      hand,
      result: winnerSeats.length ? 'hu' : 'draw',
      winnerSeats,
      summary,
      changes: scoreChanges(room.scores.filter((s) => s.hand === hand)),
    });
    if (hand === hongRules.totalEffectiveDealerTurns) room.status = 'completed';
    else {
      room.remainingMs = HAND_REVIEW_MS;
      room.nextHandReady = room.members.flatMap((member, seat) =>
        member?.botVersion ? [seat] : [],
      );
    }
    delete room.practiceTurnAt;
  }
  appendTableEvents(room, updates);
}

function advanceHong(room: SavedRoom, game: HongGame, now: number) {
  const decide = (seat: number) =>
    room.members[seat]?.botVersion === legacyHongBotVersion
      ? hongBotAction(game.players[seat]!.hand, hongActions(game, seat))
      : decideHongYuque(game, seat);
  while (room.status === 'playing' && !game.result) {
    if (game.window) {
      const responders = Object.keys(game.window.offers).map(Number);
      for (const seat of responders) {
        if (room.reactions[seat] || !room.members[seat]?.botVersion) continue;
        const choice = decide(seat);
        if (choice.type === 'SUBMIT_REACTION') room.reactions[seat] = choice.responseType;
      }
      if (responders.some((seat) => !room.reactions[seat])) return;
      recordHong(room, resolveHong(game, room.reactions));
      room.reactions = {};
    } else if (forcedHongWin(game)) {
      apply(room, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: game.current });
    } else {
      if (!room.members[game.current]?.botVersion) return;
      room.practiceTurnAt ??= now + 900;
      if (now < room.practiceTurnAt) return;
      delete room.practiceTurnAt;
      apply(room, decide(game.current));
    }
    room.epoch++;
  }
}

export function botTurnDue(room: SavedRoom): number | undefined {
  if (room.hongzhong)
    return room.status === 'playing' &&
      !room.hongzhong.result &&
      !room.hongzhong.window &&
      room.members[room.hongzhong.current]?.botVersion
      ? (room.practiceTurnAt ?? 0)
      : undefined;
  const game = room.match?.currentHand;
  return room.status === 'playing' &&
    game?.turnStage === 'waiting-for-discard' &&
    botAt(room, game.currentPlayerIndex)
    ? (room.practiceTurnAt ?? 0)
    : undefined;
}

type DecisionPhase = 'foreground' | 'sync-recovery' | 'waitUntil';

export function tickBots(
  room: SavedRoom,
  online: Set<string>,
  now: number,
  phase?: DecisionPhase,
): boolean {
  const due = botTurnDue(room);
  if (due === undefined || now < due || paused(room, online)) return false;
  if (stagingMetrics && due > 0) metric('bot-lag', { overdueMs: now - due });
  advance(room, now, phase);
  room.revision++;
  return true;
}

function botDecision<T extends { action: GameAction; plan?: unknown; fallback?: string }>(
  room: SavedRoom,
  seat: number,
  stage: string,
  decide: (observe?: (branch: DefenseDiagnostic) => void) => T,
  phase: DecisionPhase,
): T {
  if (!stagingMetrics) return decide();
  const started = performance.now();
  const common = {
    version: room.members[seat]!.botVersion!,
    hand: room.match!.currentHandIndex + 1,
    epoch: room.epoch,
    revision: room.revision,
    startedAt: Date.now(),
    seat,
    stage,
    phase,
  };
  try {
    const branches: DefenseDiagnostic[] = [];
    const decision = decide((branch) => branches.push(branch));
    const elapsed = performance.now() - started;
    const { action } = decision;
    metric('decision', {
      ...common,
      action: action.type === 'SUBMIT_REACTION' ? action.responseType : action.type,
      wallMs: elapsed > 0 ? elapsed : null,
      plan: !!decision.plan || !!room.botPengPlans?.[seat],
      fallback: !!decision.fallback,
      branches: branches.join(','),
      ok: true,
    });
    return decision;
  } catch (error) {
    metric('decision', { ...common, ok: false });
    throw error;
  }
}

export function advance(
  room: SavedRoom,
  now = Date.now(),
  phase: DecisionPhase = 'foreground',
): void {
  if (room.hongzhong) return advanceHong(room, room.hongzhong, now);
  for (let guard = 0; guard < 200; guard++) {
    const match = room.match;
    if (!match || room.status !== 'playing') return;
    const game = match.currentHand;
    if (game.phase === 'ended') {
      delete room.botPengPlans;
      if (match.currentHandStatus !== 'completed') {
        room.match = completeCurrentHand(match);
        const hand = match.currentHandIndex + 1;
        const outcome = handOutcome(game);
        appendTableEvents(room, [
          {
            type: 'hand-settled',
            hand,
            result: game.result!.type === 'draw' ? 'draw' : 'hu',
            ...outcome,
            changes: scoreChanges(
              room.scores.filter((score) => score.hand === hand),
              game.players.length,
            ),
          },
        ]);
      }
      if (room.match!.status === 'completed') {
        room.status = 'completed';
        room.remainingMs = null;
      } else if (room.remainingMs === null) {
        room.remainingMs = HAND_REVIEW_MS;
        room.nextHandReady = room.members.flatMap((member, seat) =>
          member?.botVersion ? [seat] : [],
        );
      }
      delete room.practiceTurnAt;
      return;
    }
    if (game.turnStage === 'waiting-for-draw') {
      delete room.botPengPlans;
      apply(room, { type: 'DRAW_TILE' });
      room.epoch++;
      continue;
    }
    const window = game.reactionWindow;
    if (game.turnStage === 'waiting-for-reaction' && window) {
      if (window.status === 'awaiting-resolution') {
        apply(room, { type: 'RESOLVE_REACTION_WINDOW' });
        const next = room.match!.currentHand;
        const seat = next.currentPlayerIndex;
        const plan = room.botPengPlans?.[seat];
        const meld = next.players[seat]?.melds.at(-1);
        if (
          plan &&
          next.turnStage === 'waiting-for-discard' &&
          meld?.type === 'peng' &&
          meld.claimedTileId === plan.claimedTileId
        )
          room.botPengPlans = { [seat]: plan };
        else delete room.botPengPlans;
        room.reactions = {};
        room.epoch++;
        continue;
      }
      for (const available of window.availableReactions) {
        if (room.reactions[String(available.playerIndex)]) continue;
        const bot = botAt(room, available.playerIndex);
        if (bot) {
          const { action, plan } = botDecision(
            room,
            available.playerIndex,
            'reaction',
            (observe) =>
              'turns' in bot
                ? bot.turns.reaction(
                    {
                      ...game,
                      pendingAction: {
                        type: 'reaction',
                        playerIndex: available.playerIndex,
                        seat: available.seat,
                      },
                    },
                    available.playerIndex,
                    undefined,
                    false,
                    observe,
                  )
                : decideBot(bot.strategy, {
                    type: 'reaction',
                    playerIndex: available.playerIndex,
                    responses: available.responseTypes,
                  }),
            phase,
          );
          if (action.type === 'SUBMIT_REACTION')
            room.reactions[String(available.playerIndex)] = action.responseType;
          if (plan) (room.botPengPlans ??= {})[available.playerIndex] = plan;
        } else if (available.responseTypes.every((type) => type === 'pass'))
          room.reactions[String(available.playerIndex)] = 'pass';
      }
      if (!window.responderOrder.every((r) => room.reactions[String(r.playerIndex)])) return;
      for (const responder of window.responderOrder) {
        const type = room.reactions[String(responder.playerIndex)] as
          'pass' | 'hu' | 'peng' | 'ming-gang';
        apply(room, {
          type: 'SUBMIT_REACTION',
          playerIndex: responder.playerIndex,
          responseType: type,
        });
      }
      continue;
    }
    if (game.turnStage === 'waiting-for-di-hu-decision') {
      const playerIndex = game.pendingAction.playerIndex;
      const bot = playerIndex === null ? undefined : botAt(room, playerIndex);
      if (bot && playerIndex !== null) {
        const decision = botDecision(
          room,
          playerIndex,
          'di-hu',
          () =>
            'turns' in bot
              ? bot.turns.diHu(game, playerIndex)
              : decideBot(bot.strategy, { type: 'di-hu', playerIndex }),
          phase,
        );
        apply(room, decision.action);
        room.epoch++;
        continue;
      }
    }
    const bot = botAt(room, game.currentPlayerIndex);
    if (game.turnStage === 'waiting-for-discard' && bot) {
      room.practiceTurnAt ??= now + 900;
      if (now < room.practiceTurnAt) return;
      delete room.practiceTurnAt;
      const plan = room.botPengPlans?.[game.currentPlayerIndex];
      const decision = botDecision(
        room,
        game.currentPlayerIndex,
        'discard-turn',
        (observe) =>
          'turns' in bot
            ? bot.turns.discard(game, undefined, false, plan, observe)
            : decideDiscardTurn(game, bot.strategy),
        phase,
      );
      delete room.botPengPlans;
      apply(room, decision.action);
      room.epoch++;
      continue;
    }
    return;
  }
  throw new Error('自动推进超出安全边界');
}
export function reviewToken(room: SavedRoom, secret: string): string {
  return createHmac('sha256', secret)
    .update(
      room.id +
        ':' +
        room.epoch +
        ':next:' +
        (room.hongzhong?.hand ?? room.match?.currentHandIndex),
    )
    .digest('hex');
}
export function confirmNextHand(
  room: SavedRoom,
  seat: number,
  token: string | undefined,
  online: Set<string>,
  secret: string,
): void {
  if (
    !Number.isInteger(seat) ||
    seat < 0 ||
    seat >= room.members.length ||
    !isHuman(room.members[seat] ?? null) ||
    room.status !== 'playing' ||
    room.remainingMs === null ||
    (!room.hongzhong?.result && room.match?.currentHandStatus !== 'completed') ||
    token !== reviewToken(room, secret)
  )
    throw new Error('本局结算已结束，请刷新牌局状态');
  if (paused(room, online)) throw new Error('有玩家掉线，等待重连后再开始');
  room.nextHandReady = [...new Set([...(room.nextHandReady ?? []), seat])];
  if (room.nextHandReady.length === roomConfig(roomRuleSet(room)).playerCount) nextHand(room);
}
export function nextHand(room: SavedRoom): void {
  if (room.status !== 'playing') return;
  if (!room.hongzhong?.result) {
    if (!room.match || room.match.currentHandStatus !== 'completed') return;
    room.match = prepareNextHand(room.match);
  }
  room.remainingMs = null;
  room.reactions = {};
  startHand(room);
}
export function choices(
  room: SavedRoom,
  seat: number,
  secret: string,
): { view: ActionChoice; action: GameAction }[] {
  const state = room.match?.currentHand;
  if (room.status !== 'playing') return [];
  const result: { view: ActionChoice; action: GameAction }[] = [];
  const add = (action: GameAction, label: string, kind: string, tileId?: string) => {
    const token = createHmac('sha256', secret)
      .update(JSON.stringify([room.id, room.epoch, seat, action]))
      .digest('base64url');
    result.push({ action, view: { token, label, kind, ...(tileId ? { tileId } : {}) } });
  };
  if (room.hongzhong) {
    if (room.reactions[seat]) return [];
    for (const action of hongActions(room.hongzhong, seat)) {
      switch (action.type) {
        case 'DISCARD_TILE':
          add(action, '出牌', 'discard', action.tileId);
          break;
        case 'DECLARE_AN_GANG':
          add(action, '暗杠 ' + faceLabel(action.tileFace), 'an-gang');
          break;
        case 'DECLARE_BU_GANG': {
          const meld = room.hongzhong.players[seat]!.melds.find(
            (m) => m.tiles[0]!.suit + '-' + m.tiles[0]!.rank === action.meldId,
          )!;
          add(action, '补杠 ' + tileView(meld.tiles[0]!).label, 'bu-gang');
          break;
        }
        case 'DECLARE_SELF_DRAW_HU':
          add(action, '自摸胡', 'hu');
          break;
        case 'SUBMIT_REACTION':
          add(
            action,
            action.responseType === 'hu' && room.hongzhong.window?.source === 'bu-gang'
              ? '抢杠胡 ' + tileView(room.hongzhong.window.tile).label
              : { pass: '过', hu: '胡', peng: '碰', 'ming-gang': '明杠' }[action.responseType],
            action.responseType,
          );
          break;
      }
    }
    return result;
  }
  if (!state || state.phase !== 'playing') return [];
  if (state.turnStage === 'waiting-for-reaction') {
    if (!room.reactions[String(seat)]) {
      const availability = state.reactionWindow?.availableReactions.find(
        (a) => a.playerIndex === seat,
      );
      for (const responseType of availability?.responseTypes ?? []) {
        add(
          { type: 'SUBMIT_REACTION', playerIndex: seat, responseType },
          { pass: '过', hu: '胡', peng: '碰', 'ming-gang': '明杠' }[responseType],
          responseType,
        );
      }
    }
    return result;
  }
  if (getAvailableDiHuDecision(state, seat)) {
    add(
      { type: 'SUBMIT_DI_HU_DECISION', playerIndex: seat, decision: 'declare' },
      '报地胡',
      'di-hu',
    );
    add({ type: 'SUBMIT_DI_HU_DECISION', playerIndex: seat, decision: 'pass' }, '不报', 'pass');
    return result;
  }
  if (state.currentPlayerIndex !== seat || state.turnStage !== 'waiting-for-discard') return result;
  for (const tile of state.players[seat]!.hand) {
    const action: GameAction = { type: 'DISCARD_TILE', tileId: tile.id };
    if (applyAction(state, action) !== state) add(action, '出牌', 'discard', tile.id);
  }
  for (const face of getAvailableAnGangs(state, seat)) {
    const action: GameAction = { type: 'DECLARE_AN_GANG', playerIndex: seat, tileFace: face };
    if (applyAction(state, action) !== state) add(action, '暗杠 ' + faceLabel(face), 'an-gang');
  }
  for (const candidate of getAvailableBuGangs(state, seat))
    add(
      { type: 'DECLARE_BU_GANG', playerIndex: seat, meldId: candidate.targetMeldId },
      '补杠 ' + faceLabel(candidate.tileFace),
      'bu-gang',
    );
  if (getAvailableSelfDrawHu(state, seat))
    add({ type: 'DECLARE_SELF_DRAW_HU', playerIndex: seat }, '自摸胡', 'hu');
  return result;
}
export function view(
  room: SavedRoom,
  session: string,
  online: Set<string>,
  secret: string,
): RoomView {
  const self = room.members.findIndex((m) => m?.session === session);
  const match = room.match,
    game = match?.currentHand;
  const stopped = paused(room, online);
  const hong = room.hongzhong;
  const hints =
    hong && self >= 0 && !stopped && room.status === 'playing' ? hongWaits(hong, self) : undefined;
  const available = stopped
    ? []
    : choices(room, self, secret).map(({ view }) => {
        const waits = view.tileId && hints?.afterDiscard.get(view.tileId);
        return waits ? { ...view, waits: waits.map(publicTile) } : view;
      });
  const diHuStage = game?.turnStage === 'waiting-for-di-hu-decision';
  return {
    ruleSetId: roomRuleSet(room),
    totalEffectiveDealerTurns: roomConfig(roomRuleSet(room)).totalEffectiveDealerTurns,
    id: room.id,
    revision: room.revision,
    self,
    host: room.host,
    status: room.status,
    paused: stopped,
    ...(room.status === 'waiting' && self === room.host && roomRuleSet(room) !== 'nanjing-open-duo'
      ? { botOptions: room.ruleSetId === 'hongzhong' ? [{ ...hongYuque }] : roomBotOptions() }
      : {}),
    players: room.members.map((member, seat) => {
      if (!member) return null;
      const player = game?.players[seat];
      const draw = game?.selfDrawProvenance;
      const drawnTileId =
        draw?.playerIndex === seat && player?.hand.some((tile) => tile.id === draw.tileId)
          ? draw.tileId
          : undefined;
      return {
        seat,
        ...(isHuman(member)
          ? { name: member.name, connected: online.has(member.session), ready: member.ready }
          : {
              name: member.botVersion === hongYuque.version ? hongYuque.name : roomBotName,
              botVersion: member.botVersion,
              connected: true,
              ready: true,
            }),
        ...(hong
          ? hongPlayerView(hong, seat, seat === self)
          : {
              handCount: player?.hand.length ?? 0,
              ...(seat === self
                ? {
                    hand: [...(player?.hand ?? [])].sort(compareHandTiles).map(tileView),
                    ...(drawnTileId ? { drawnTileId } : {}),
                  }
                : drawnTileId &&
                    draw?.source !== 'initial-dealer' &&
                    game?.turnStage === 'waiting-for-discard'
                  ? { hasDrawnTile: true as const }
                  : {}),
              flowers: player?.flowers.map(publicTile) ?? [],
              melds:
                player?.melds.map((m) => ({
                  kind: m.type,
                  tiles: m.tiles.map(publicTile),
                  ...(m.claimedTileId
                    ? { claimedTileIndex: m.tiles.findIndex((tile) => tile.id === m.claimedTileId) }
                    : {}),
                  ...(m.fromPlayerIndex !== undefined ? { fromSeat: m.fromPlayerIndex } : {}),
                })) ?? [],
              discards:
                player?.discardPile
                  .filter((d) => !d.claimedByMeldId)
                  .map((d) => tileView(d.tile)) ?? [],
              diHu:
                game?.diHuDeclarations?.declarations.some((d) => d.playerIndex === seat) ?? false,
              score: match?.cumulativeScores[seat] ?? (room.ruleSetId === 'hongzhong' ? 0 : 1000),
              ...(game?.globalRacks?.[seat]?.active
                ? { rack: publicTile(game.globalRacks[seat]!.tile) }
                : {}),
            }),
        ...(seat === self && hints?.waits.length ? { waits: hints.waits.map(publicTile) } : {}),
      };
    }),
    hand: hong?.hand ?? (match?.currentHandIndex ?? 0) + 1,
    effectiveTurn: hong?.hand ?? match?.effectiveDealerTurn ?? 1,
    dealer: hong?.dealer ?? match?.dealerIndex ?? 0,
    current: hong
      ? hong.window || hong.result
        ? null
        : hong.current
      : diHuStage || game?.turnStage === 'waiting-for-reaction'
        ? null
        : (game?.currentPlayerIndex ?? null),
    remaining: hong?.wall.length ?? game?.wall.length ?? 0,
    ...(game && { remainingFlowers: game.wall.filter(isFlowerTile).length }),
    phase: hong
      ? hong.result
        ? 'ended'
        : hong.window
          ? 'waiting-for-reaction'
          : 'waiting-for-discard'
      : (game?.turnStage ?? 'waiting'),
    ...(hong?.window
      ? { responseWindow: { source: hong.window.source, actorSeat: hong.current } }
      : {}),
    ...(game?.turnStage === 'waiting-for-reaction' &&
    game.reactionWindow &&
    game.reactionWindow.status !== 'closed'
      ? {
          responseWindow: {
            source: game.reactionWindow.source,
            actorSeat:
              game.reactionWindow.source === 'discard'
                ? game.reactionWindow.fromPlayerIndex
                : game.reactionWindow.intent.declarerPlayerIndex,
          },
        }
      : {}),
    actions: { choices: available },
    scores: room.scores.slice(-100).map(publicScore),
    tableEvents: room.tableEvents.slice(-100).map(publicTableEvent),
    result: hong?.result
      ? hong.result.winners.length
        ? '本局结算'
        : '流局'
      : game?.result
        ? game.result.type === 'draw'
          ? '流局'
          : '本局结算'
        : null,
    ...(room.status === 'playing' && room.remainingMs !== null
      ? {
          nextHandReady: [...(room.nextHandReady ?? [])],
          nextHandToken: reviewToken(room, secret),
        }
      : {}),
    nextHandSeconds: room.remainingMs === null ? null : Math.ceil(room.remainingMs / 1000),
    ...(hong?.lastDiscard ? { lastDiscard: tileView(hong.lastDiscard) } : {}),
    ...(game?.lastDiscard ? { lastDiscard: tileView(game.lastDiscard.tile) } : {}),
  };
}
