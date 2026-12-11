import { useEffect, useRef, useState } from 'react';
import { io } from './cloud-socket';
import type { RoomSocket } from './cloud-socket';
import type {
  RoomView,
  RoomEvent,
  RoomCommand,
  CommandAck,
  RoomRuleSetId,
} from '@nanjing-mahjong/shared-types';
import { isSupportedRoomMode, roomModeName, seatName } from './room-mode';

import jinlingArt from './assets/jinling-table.svg?url&no-inline';
import { BotAvatar } from './BotAvatar';
import { MahjongTable } from './MahjongTable';
import { ScoreDetails } from './ScoreDetails';
import { TableNotification } from './TableNotification';
import { collectTableNotices, createNotificationCursor } from './table-notifications';
import type { TableNotice } from './table-notifications';
import { TableHistory } from './TableHistory';
import { updateTableHistory } from './table-history';
import type { TableHistoryState } from './table-history';
import { SoundSettings } from './SoundSettings';
import { TableBroadcastDelta, TableBroadcastText } from './TableBroadcast';
import { collectTableBroadcasts, useTableBroadcasts } from './table-broadcasts';
import {
  collectTableFeedback,
  createTableAudio,
  readSoundMode,
  saveSoundMode,
  visualForEvent,
} from './table-feedback';
import type { SoundMode, TableFeedback } from './table-feedback';

const seats = ['东', '南', '西', '北'];
const labels: Record<string, string> = {
  'men-qing': '门清',
  'all-pungs': '对对胡',
  'global-single-wait': '全球独钓',
  'mixed-one-suit': '混一色',
  'pure-one-suit': '清一色',
  'seven-pairs': '七对',
  'dragon-seven-pairs': '龙七对',
  'no-flower': '无花果',
  'pressure-absolute': '压绝',
  'di-hu': '地胡',
  'tian-hu': '天胡',
  'hua-kai': '花开',
  'gang-kai': '杠开',
  'an-gang-created': '暗杠',
  'ming-gang-created': '明杠',
  'bu-gang-created': '补杠',
  'flower-kong-created': '花杠',
  'follow-discard': '跟打一圈',
  'four-identical-discards': '同牌四打',
  'four-winds-gathered': '四风归齐',
  'package-resolved': '包子结算',
  'three-mouth': '三嘴包子',
  'three-pure': '三清包子',
  global: '全球包子',
  discard: '点炮',
  'self-draw': '自摸',
  'rob-bu-gang': '抢补杠胡',
};
function readable(value: string) {
  return value
    .split('、')
    .map((v) => labels[v] ?? v)
    .join(' · ');
}
type SessionReply = { roomId: string | null; transport?: 'socket.io' };
let sessionRequest: Promise<SessionReply> | undefined;
function openSession() {
  sessionRequest ??= fetch('/api/session', { method: 'POST' }).then(async (response) => {
    if (!response.ok) throw new Error('无法建立会话');
    return (await response.json()) as SessionReply;
  });
  return sessionRequest;
}
export function App() {
  const [room, setRoom] = useState<RoomView | null>(null);
  const pageRoot = useRef<HTMLElement>(null);
  const [name, setName] = useState(() => localStorage.getItem('mj_name') ?? '');
  const [roomId, setRoomId] = useState(
    () => new URLSearchParams(location.search).get('room') ?? '',
  );
  const [page, setPage] = useState<'home' | 'create' | 'join'>(() =>
    new URLSearchParams(location.search).has('room') ? 'join' : 'home',
  );
  const [customCode, setCustomCode] = useState('');
  const [ruleSetId, setRuleSetId] = useState<RoomRuleSetId>('nanjing-open');
  const [connected, setConnected] = useState(false);
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [roomOptions, setRoomOptions] = useState(false);
  const [botPicker, setBotPicker] = useState<{ roomId: string; seat?: number } | null>(null);
  const [botVersion, setBotVersion] = useState('');
  const botOptions = room?.botOptions ?? [{ version: '1.0.1', name: '雨雀V1.0.1' }];
  const selectedBot = botOptions.find(({ version }) => version === botVersion) ?? botOptions[0]!;
  const botVersionSelect = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    if (botPicker) botVersionSelect.current?.focus();
  }, [botPicker]);
  function chooseBot(roomId: string, seat?: number) {
    setBotVersion(botOptions[0]!.version);
    setBotPicker({ roomId, seat });
  }
  const roomOptionsPanel = useRef<HTMLElement>(null);
  const scoreLog = useRef<HTMLDetailsElement>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [away, setAway] = useState(() => sessionStorage.getItem('mj_away') === '1');
  const socketRef = useRef<RoomSocket | null>(null);
  const roomRef = useRef<RoomView | null>(null);
  const inFlight = useRef(false);
  const [retry, setRetry] = useState<{ event: RoomEvent; cmd: RoomCommand } | null>(null);
  const notificationCursor = useRef(createNotificationCursor());
  const feedbackCursor = useRef(createNotificationCursor());
  const [soundMode, setSoundMode] = useState(readSoundMode);
  const audio = useRef<ReturnType<typeof createTableAudio> | null>(null);
  if (!audio.current) audio.current = createTableAudio(soundMode);
  const [feedbackQueue, setFeedbackQueue] = useState<TableFeedback[]>([]);
  const [revealedSeats, setRevealedSeats] = useState<number[] | null>(null);
  useEffect(() => {
    if (!revealedSeats) return;
    const timer = setTimeout(() => setRevealedSeats(null), 1200);
    return () => clearTimeout(timer);
  }, [revealedSeats]);
  const feedback = feedbackQueue[0];
  const { active: broadcasts, setQueue: setBroadcastQueue } = useTableBroadcasts();
  function changeSound(next: SoundMode) {
    audio.current?.activate();
    audio.current?.setMode(next);
    setSoundMode(next);
    saveSoundMode(next);
  }
  useEffect(() => {
    if (!feedback || (revealedSeats && feedback.kind === 'result')) return;
    const timer = setTimeout(() => setFeedbackQueue((queue) => queue.slice(1)), 700);
    return () => clearTimeout(timer);
  }, [feedback, revealedSeats]);
  useEffect(() => {
    const activate = () => audio.current?.activate();
    const visibility = () => {
      if (document.visibilityState !== 'visible') {
        setRevealedSeats(null);
        audio.current?.clear();
        setFeedbackQueue([]);
        setBroadcastQueue([]);
      }
    };
    document.addEventListener('pointerdown', activate);
    document.addEventListener('keydown', activate);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('pointerdown', activate);
      document.removeEventListener('keydown', activate);
      document.removeEventListener('visibilitychange', visibility);
      audio.current?.clear();
    };
  }, [setBroadcastQueue]);
  const [notifications, setNotifications] = useState<TableNotice[]>([]);
  const [tableHistory, setTableHistory] = useState<TableHistoryState | null>(null);
  const notification = notifications[0];
  const notificationsBlocked = !connected || !!room?.paused || away || !!message || !!retry;
  useEffect(() => {
    if (!notification || notificationsBlocked) return;
    const timer = setTimeout(
      () => setNotifications((queue) => queue.slice(1)),
      notification.duration,
    );
    return () => clearTimeout(timer);
  }, [notification, notificationsBlocked]);
  useEffect(() => {
    roomRef.current = room;
  }, [room]);
  useEffect(() => {
    let disposed = false;
    let socket: RoomSocket | undefined;
    void openSession()
      .then(async (data) => {
        const openLocalSocket =
          data.transport === 'socket.io' ? (await import('socket.io-client')).io : undefined;
        if (disposed) return;
        if (data.roomId) {
          setRoomId(data.roomId);
          history.replaceState(null, '', `?room=${data.roomId}`);
        }
        socket = (openLocalSocket ?? io)({ autoConnect: false });
        socketRef.current = socket;
        socket.on('connect', () => {
          setConnected(true);
          setMessage('');
          // CloudSocket applies recovery synchronously, but filters an unchanged snapshot.
          queueMicrotask(() => {
            if (!disposed && notificationCursor.current.roomId === null && roomRef.current)
              collectTableNotices(notificationCursor.current, roomRef.current);
            if (!disposed && feedbackCursor.current.roomId === null && roomRef.current)
              collectTableFeedback(feedbackCursor.current, roomRef.current);
          });
        });
        socket.on('disconnect', () => {
          setConnected(false);
          setRevealedSeats(null);
          notificationCursor.current = createNotificationCursor();
          feedbackCursor.current = createNotificationCursor();
          audio.current?.clear();
          setFeedbackQueue([]);
          setBroadcastQueue([]);
          setNotifications([]);
        });
        socket.on('connect_error', () => setMessage('连接失败，正在重试；请确认游戏服务已启动'));
        socket.on('session:replaced', () => {
          socket?.disconnect();
          setMessage('你的座位已在另一页面打开。关闭另一页面后刷新可接管。');
        });
        socket.on('room:state', (value: RoomView) => {
          if (!isSupportedRoomMode(value)) {
            setMessage('房间玩法或人数与当前页面不兼容，请刷新页面后重试。');
            socket?.disconnect();
            return;
          }
          setTableHistory((previous) => updateTableHistory(previous, value));
          const previous = roomRef.current;
          const livePrevious =
            feedbackCursor.current.roomId === value.id &&
            previous?.id === value.id &&
            previous.revision < value.revision
              ? previous
              : null;
          const newHand = previous?.id === value.id && previous.hand !== value.hand;
          if (
            previous?.id !== value.id ||
            (value.status === 'waiting' &&
              previous.status !== 'waiting' &&
              value.revision >= previous.revision)
          ) {
            setNotifications([]);
            audio.current?.clear();
            setFeedbackQueue([]);
            setBroadcastQueue([]);
          } else if (newHand) {
            audio.current?.clear();
            setFeedbackQueue([]);
            setBroadcastQueue([]);
          }
          const added = collectTableNotices(notificationCursor.current, value);
          if (added.length) setNotifications((queue) => [...queue, ...added]);
          const events = collectTableFeedback(feedbackCursor.current, value).filter(
            (event) => event.hand === value.hand,
          );
          if (
            newHand ||
            previous?.id !== value.id ||
            !value.result ||
            value.paused ||
            value.status === 'ended'
          ) {
            setRevealedSeats(null);
          }
          if (
            value.result &&
            !value.paused &&
            value.status !== 'ended' &&
            document.visibilityState === 'visible'
          ) {
            const settled = events.find((event) => event.type === 'hand-settled');
            const winners =
              settled?.winnerSeats ??
              events.flatMap((event) => (event.type === 'hu' ? event.winnerSeats : []));
            if (winners.length) setRevealedSeats([...new Set(winners)]);
          }
          const visuals = events.flatMap(
            (event) => visualForEvent(event, value, livePrevious) ?? [],
          );
          if (document.visibilityState === 'visible') {
            if (visuals.length) setFeedbackQueue((queue) => [...queue, ...visuals]);
            const cues = collectTableBroadcasts(events, value, livePrevious);
            if (cues.length) setBroadcastQueue((queue) => [...queue, ...cues]);
          }
          audio.current?.enqueue(events, value, livePrevious);
          roomRef.current = value;
          setRoom(value);
          setRoomId(value.id);
          history.replaceState(null, '', `?room=${value.id}`);
        });
        socket.on('room:expired', () =>
          setMessage('房间已因 30 分钟无操作自动解散，可以创建或加入新房间。'),
        );
        socket.on('room:left', () => {
          setTableHistory(null);
          setRevealedSeats(null);
          notificationCursor.current = createNotificationCursor();
          feedbackCursor.current = createNotificationCursor();
          audio.current?.clear();
          setFeedbackQueue([]);
          setBroadcastQueue([]);
          setNotifications([]);
          roomRef.current = null;
          setRoom(null);
          setAway(false);
          sessionStorage.removeItem('mj_away');
          setRoomId('');
          setPage('home');
          history.replaceState(null, '', location.pathname);
        });
        if (sessionStorage.getItem('mj_away') !== '1' || !data.roomId) {
          sessionStorage.removeItem('mj_away');
          setAway(false);
          socket.connect();
        }
      })
      .catch(() => setMessage('服务连接失败，请刷新页面重试'));
    return () => {
      disposed = true;
      socket?.disconnect();
      socketRef.current = null;
    };
  }, [setBroadcastQueue]);
  function transmit(event: RoomEvent, cmd: RoomCommand) {
    if (inFlight.current || !connected) return;
    inFlight.current = true;
    setPending(true);
    setMessage('');
    setRetry(null);
    socketRef.current?.timeout(6000).emit(event, cmd, (error: Error | null, ack?: CommandAck) => {
      inFlight.current = false;
      setPending(false);
      if (error || !ack) {
        setMessage('尚未收到确认。请重试同一操作，系统会避免重复处理。');
        setRetry({ event, cmd });
        return;
      }
      if (!ack.ok) {
        setMessage(ack.error?.message ?? '操作失败');
        return;
      }
      if (event === 'room:leave' && roomRef.current?.status === 'playing') {
        sessionStorage.setItem('mj_away', '1');
        setAway(true);
        setMessage('');
        history.replaceState(null, '', location.pathname);
      }
      if (event === 'room:create' || event === 'room:join')
        localStorage.setItem('mj_name', name.trim());
    });
  }
  function command(event: RoomEvent, extra: Partial<RoomCommand> = {}) {
    transmit(event, {
      commandId: Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join(''),
      roomId: roomRef.current?.id ?? (roomId || undefined),
      ...extra,
    });
  }
  const me = room?.players[room.self];
  const enabled = connected && !pending && !room?.paused;
  const finished = room?.status === 'completed' || room?.status === 'ended';
  const playing = (room?.status === 'playing' || !!revealedSeats) && !away;
  const duo = room?.ruleSetId === 'nanjing-open-duo';
  const managesBots =
    room?.ruleSetId === 'nanjing-open' && room.status === 'waiting' && room.self === room.host;
  const seatsNeeded = room?.players.filter((player) => !player?.connected || !player.ready).length;
  useEffect(() => {
    const viewport = pageRoot.current?.closest('.app-viewport--touch');
    if (!playing && viewport && document.fullscreenElement === viewport)
      void document.exitFullscreen().catch(() => {});
  }, [playing]);
  useEffect(() => {
    pageRoot.current?.closest('.app-viewport--touch .app-scroll')?.scrollTo(0, 0);
  }, [room?.id, room?.status, away, page]);
  useEffect(() => {
    if (!playing || !roomOptions) return;
    const trigger = document.activeElement;
    roomOptionsPanel.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, [playing, roomOptions]);
  function openLobbyPage(next: typeof page) {
    setPage(next);
    setMessage('');
    if (next === 'home' && new URLSearchParams(location.search).has('room')) {
      history.replaceState(null, '', location.pathname);
    }
  }
  async function share() {
    const url = new URL(location.href);
    url.search = `?room=${room!.id}`;
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage('邀请链接已复制');
    } catch {
      setMessage('请复制地址栏中的房间链接发给朋友');
    }
  }
  async function copyRoomId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setMessage('房间号已复制');
    } catch {
      setMessage('房间号：' + id);
    }
  }
  return (
    <main ref={pageRoot} className={playing ? 'game-shell' : 'shell jinling-lobby'}>
      <header className="header">
        <div className="brand">
          <span className="brand-mark">南</span>
          <span>南京麻将</span>
        </div>
        <span className={connected ? 'connection online' : 'connection'}>
          {away
            ? '已暂离牌桌'
            : connected
              ? '已连接'
              : room
                ? '正在重连并恢复房间状态'
                : '正在连接服务'}
        </span>
      </header>
      {(room?.status === 'waiting' || away) && (
        <SoundSettings mode={soundMode} onChange={changeSound} />
      )}
      {message && (
        <div className="notice" role="status">
          {message}
          {retry && (
            <button
              disabled={!connected || pending}
              onClick={() => transmit(retry.event, retry.cmd)}
            >
              重试操作
            </button>
          )}
        </div>
      )}
      {away ? (
        <section className="away-panel">
          <span className="eyebrow">好友大厅 · 座位已保留</span>
          <h1>歇一会，牌桌等你。</h1>
          <p>
            你已暂离房间 <strong>{roomId}</strong>。牌局暂停，已结算分数和手牌保留。
          </p>
          <p>返回原房间后可继续。如果不想再打，可提前结束本将，再退出房间或创建新房间。</p>
          <button
            className="primary"
            onClick={() => {
              sessionStorage.removeItem('mj_away');
              setAway(false);
              setMessage('');
              socketRef.current?.connect();
            }}
          >
            返回原房间
          </button>
        </section>
      ) : !room ? (
        <section className="lobby-felt">
          <svg className="lobby-river" viewBox="0 0 300 100" aria-hidden="true">
            <use href={`${jinlingArt}#river-art`} />
          </svg>
          {page === 'home' ? (
            <div className="lobby-home">
              <div className="lobby-tiles" aria-hidden="true">
                <span>金</span>
                <span>陵</span>
              </div>
              <h1>金陵牌室</h1>
              <div className="lobby-actions">
                <button className="primary" onClick={() => openLobbyPage('create')}>
                  创建房间
                </button>
                <button onClick={() => openLobbyPage('join')}>加入房间</button>
              </div>
            </div>
          ) : (
            <div className="lobby-entry">
              <button
                className="lobby-back"
                type="button"
                onClick={() => openLobbyPage('home')}
                disabled={pending}
              >
                <span aria-hidden="true">← </span>返回首页
              </button>
              <form
                className="entry-card"
                onSubmit={(e) => {
                  e.preventDefault();
                  command(page === 'join' ? 'room:join' : 'room:create', {
                    name,
                    roomId: (page === 'join' ? roomId.trim() : customCode.trim()) || undefined,
                    ...(page === 'create' ? { ruleSetId } : {}),
                  });
                }}
              >
                <h1>{page === 'join' ? '加入房间' : '创建房间'}</h1>
                {page === 'create' && (
                  <>
                    <label htmlFor="room-mode">玩法模式</label>
                    <select
                      id="room-mode"
                      value={ruleSetId}
                      onChange={(event) => setRuleSetId(event.target.value as RoomRuleSetId)}
                      disabled={pending}
                    >
                      <option value="nanjing-open">四人敞开头 · 16个有效庄次</option>
                      <option value="nanjing-open-duo">双人敞开头 · 8个有效庄次</option>
                    </select>
                  </>
                )}
                <label htmlFor="name">你的昵称</label>
                <input
                  id="name"
                  maxLength={16}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="朋友们怎么称呼你？"
                  autoComplete="nickname"
                />
                <label htmlFor="room-code">
                  {page === 'join' ? '房间号' : '自定义房间号（可选）'}
                </label>
                <input
                  id="room-code"
                  value={page === 'join' ? roomId : customCode}
                  onChange={(e) =>
                    page === 'join' ? setRoomId(e.target.value) : setCustomCode(e.target.value)
                  }
                  maxLength={12}
                  minLength={6}
                  pattern={page === 'join' ? '[A-Za-z0-9_-]{6,12}' : '[0-9]{6,12}'}
                  required={page === 'join'}
                  inputMode={page === 'join' ? 'text' : 'numeric'}
                  placeholder={
                    page === 'join' ? '输入好友分享的房间号' : '6～12 位数字，留空自动生成'
                  }
                  autoComplete="off"
                />
                <button className="primary" disabled={!connected || pending || !name.trim()}>
                  {pending ? '正在入座…' : page === 'join' ? '加入房间' : '创建房间'}
                </button>
              </form>
            </div>
          )}
        </section>
      ) : (
        <>
          {!playing && (
            <section className="room-bar">
              <div>
                <span className="eyebrow">
                  好友房 · {room.id} · {roomModeName(room)}
                </span>
                <h2>
                  {room.status === 'waiting'
                    ? '等朋友，开好局'
                    : room.status === 'ended'
                      ? '本将已提前结束'
                      : '一将圆满结束'}
                </h2>
              </div>
              <div className="buttons">
                <button onClick={() => void copyRoomId(room.id)}>复制房间号</button>
                <button
                  className={room.status === 'waiting' ? 'primary' : undefined}
                  onClick={() => void share()}
                >
                  复制邀请链接
                </button>
                <button className="room-options-trigger" onClick={() => setRoomOptions(true)}>
                  房间选项
                </button>
                <button onClick={() => command('room:leave')} disabled={!connected || pending}>
                  离开房间
                </button>
              </div>
            </section>
          )}
          {room.status === 'waiting' ? (
            <section className={`waiting lobby-felt${managesBots ? ' waiting--bot-controls' : ''}`}>
              <div className={duo ? 'seat-grid seat-grid--duo' : 'seat-grid'}>
                {room.players.map((player, i) => (
                  <article
                    className={`seat-card${i === room.self ? ' you' : ''}${player?.connected && player.ready ? ' seat-ready' : ''}`}
                    key={i}
                  >
                    <span className="seat-wind">
                      {player?.botVersion ? (
                        <BotAvatar />
                      ) : player ? (
                        <svg viewBox="0 0 64 64" aria-hidden="true">
                          <use href={`${jinlingArt}#av${i}`} />
                        </svg>
                      ) : duo ? (
                        '席'
                      ) : (
                        seats[i]
                      )}
                    </span>
                    <h3>{player?.name ?? '虚位以待'}</h3>
                    <p>
                      {player
                        ? player.connected
                          ? player.ready
                            ? '已准备'
                            : '尚未准备'
                          : '暂时离线'
                        : '等待好友加入'}
                    </p>
                    <small>
                      {i === room.host ? '房主 ' : ''}
                      {i === room.self ? '你' : ''}
                    </small>
                    {managesBots && (!player || player.botVersion) && (
                      <button
                        type="button"
                        className="seat-bot-control"
                        aria-label={`${player ? '移除人机' : '添加人机'}（${seats[i]}位）`}
                        disabled={!enabled}
                        onClick={() => {
                          if (player) command('room:remove-bot', { seat: i });
                          else chooseBot(room.id, i);
                        }}
                      >
                        {player ? '移除人机' : '添加人机'}
                      </button>
                    )}
                  </article>
                ))}
              </div>
              <div className="waiting-actions">
                {managesBots && (
                  <button
                    type="button"
                    className="fill-bots-control"
                    disabled={!enabled || room.players.every(Boolean)}
                    onClick={() => chooseBot(room.id)}
                  >
                    一键补齐人机
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!enabled}
                  onClick={() => command('room:ready', { ready: !me?.ready })}
                >
                  {me?.ready ? '取消准备' : '准备好了'}
                </button>
              </div>
              <p className="waiting-status" role="status">
                {seatsNeeded
                  ? `还需 ${seatsNeeded} 人在线并准备 · 全员准备后自动开局`
                  : '正在开局…'}
              </p>
            </section>
          ) : (
            <>
              {room.paused && (
                <div className="pause-banner" role="alert">
                  牌局已暂停 · 等待{' '}
                  {room.players
                    .filter((p) => p && !p.connected)
                    .map((p) => p!.name)
                    .join('、')}{' '}
                  回来，座位和牌局已保留。
                </div>
              )}
              {finished && !revealedSeats ? (
                <section className="final-panel">
                  <SoundSettings mode={soundMode} onChange={changeSound} />
                  <TableNotification notice={notificationsBlocked ? undefined : notification} />
                  <TableHistory key={room.id} history={tableHistory} />
                  <h2>
                    <span
                      className={feedback?.kind === 'result' ? 'feedback-target' : undefined}
                      data-feedback-id={feedback?.kind === 'result' ? feedback.id : undefined}
                    >
                      {room.status === 'ended' ? '牌局提前结束' : '本将结束'}
                    </span>
                  </h2>
                  <TableBroadcastText cue={broadcasts.find((cue) => cue.seat === undefined)} />
                  <div className="ranking">
                    {room.players
                      .filter((p) => p !== null)
                      .sort((a, b) => b.score - a.score)
                      .map((p) => {
                        const rank = 1 + room.players.filter((o) => o && o.score > p.score).length;
                        return (
                          <div key={p.seat} data-rank={rank}>
                            <span>第 {rank} 名</span>
                            <strong>{seatName(p)}</strong>
                            <b>{p.score}</b>
                            <small>
                              {p.score - 1000 >= 0 ? '+' : ''}
                              {p.score - 1000}
                            </small>
                            <TableBroadcastText
                              cue={broadcasts.find((cue) => cue.seat === p.seat)}
                            />
                            <TableBroadcastDelta
                              cue={broadcasts.find((cue) => cue.changes)}
                              seat={p.seat}
                            />
                          </div>
                        );
                      })}
                  </div>
                  {room.scores.some((score) => score.hand === room.hand) && (
                    <section className="final-hand-details">
                      <h3>最后一手计分明细</h3>
                      {room.scores
                        .filter((score) => score.hand === room.hand)
                        .map((score, i) => (
                          <ScoreDetails
                            key={i}
                            score={score}
                            players={room.players}
                            readable={readable}
                            ruleSetId={room.ruleSetId}
                          />
                        ))}
                    </section>
                  )}
                  {room.self === room.host && (
                    <button
                      className="primary"
                      disabled={!connected || pending}
                      onClick={() => command('room:rematch')}
                    >
                      再来一将
                    </button>
                  )}
                </section>
              ) : (
                <MahjongTable
                  revealedSeats={revealedSeats}
                  soundMode={soundMode}
                  onSoundModeChange={changeSound}
                  feedback={notificationsBlocked ? undefined : feedback}
                  broadcasts={broadcasts}
                  history={tableHistory}
                  notification={notificationsBlocked ? undefined : notification}
                  key={`${room.id}-${room.hand}`}
                  room={room}
                  connected={connected}
                  pending={pending}
                  confirmationUnknown={Boolean(retry)}
                  onAction={(choice) => {
                    const latest = roomRef.current;
                    if (
                      latest &&
                      !latest.paused &&
                      !latest.result &&
                      latest.actions.choices.some((current) => current.token === choice.token)
                    )
                      command('game:action', { token: choice.token });
                  }}
                  readable={readable}
                  onRoomOptions={() => setRoomOptions(true)}
                  onNextHand={() => command('room:next-ready', { token: room.nextHandToken })}
                />
              )}
              <details className="score-log" ref={scoreLog}>
                <summary>结算明细 · 最近 {room.scores.length} 项</summary>
                {[...room.scores].reverse().map((s, i) => (
                  <ScoreDetails
                    key={i}
                    score={s}
                    players={room.players}
                    readable={readable}
                    ruleSetId={room.ruleSetId}
                    showHand
                  />
                ))}
              </details>
            </>
          )}
        </>
      )}
      {botPicker && room?.id === botPicker.roomId && managesBots && !away && (
        <div className="modal-backdrop" onClick={() => setBotPicker(null)}>
          <form
            className="confirm bot-version-picker"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bot-version-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setBotPicker(null);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const { seat } = botPicker;
              setBotPicker(null);
              if (!enabled) return;
              if (seat === undefined)
                command('room:fill-bots', { botVersion: selectedBot.version });
              else command('room:add-bot', { seat, botVersion: selectedBot.version });
            }}
          >
            <h2 id="bot-version-title">
              {botPicker.seat === undefined
                ? '一键补齐人机'
                : `添加人机（${seats[botPicker.seat]}位）`}
            </h2>
            <label htmlFor="bot-version">雨雀版本</label>
            <select
              id="bot-version"
              ref={botVersionSelect}
              value={selectedBot.version}
              onChange={(event) => setBotVersion(event.target.value)}
            >
              {botOptions.map(({ version, name }) => (
                <option key={version} value={version}>
                  {name}
                </option>
              ))}
            </select>
            <div className="buttons">
              <button type="button" onClick={() => setBotPicker(null)}>
                取消
              </button>
              <button type="submit" className="primary" disabled={!enabled}>
                确认
              </button>
            </div>
          </form>
        </div>
      )}
      {roomOptions && room && !away && (
        <div className="modal-backdrop" onClick={() => setRoomOptions(false)}>
          <section
            className="confirm room-options-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="room-options-title"
            tabIndex={-1}
            ref={roomOptionsPanel}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setRoomOptions(false);
            }}
          >
            <h2 id="room-options-title">房间选项</h2>
            <p>
              房间 {room.id} ·{' '}
              {room.self === room.host ? '你是房主' : '房主：' + room.players[room.host]?.name}
            </p>
            <div className="room-option-list">
              <button onClick={() => void share()}>复制邀请链接</button>
              {playing && <button onClick={() => void copyRoomId(room.id)}>复制房间号</button>}
              {playing && (
                <button
                  onClick={() => {
                    if (scoreLog.current) scoreLog.current.open = true;
                    setRoomOptions(false);
                  }}
                >
                  查看结算明细
                </button>
              )}
              {room.status === 'playing' && (
                <button
                  className="danger"
                  disabled={!connected || pending}
                  onClick={() => {
                    setRoomOptions(false);
                    setConfirmEnd(true);
                  }}
                >
                  提前结束本将
                </button>
              )}
              <button
                disabled={!connected || pending}
                onClick={() => {
                  setRoomOptions(false);
                  if (room.status === 'playing') setConfirmLeave(true);
                  else command('room:leave');
                }}
              >
                {room.status === 'playing' ? '暂离房间，返回大厅' : '退出房间，返回大厅'}
              </button>
              <button onClick={() => setRoomOptions(false)}>返回牌桌</button>
            </div>
            {room.status === 'playing' && (
              <p className="muted">
                暂离会保留座位并暂停牌局；房内每位玩家均可提前结束本将，已结算分数保留。30
                分钟无人操作将自动解散房间。
              </p>
            )}
          </section>
        </div>
      )}
      {confirmLeave && (
        <div className="modal-backdrop">
          <section
            className="confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="leave-title"
          >
            <h2 id="leave-title">暂离房间？</h2>
            <p>你将返回大厅，座位和牌局保留。其他玩家需要等待你回来，或提前结束本将。</p>
            <div className="buttons">
              <button onClick={() => setConfirmLeave(false)}>继续打牌</button>
              <button
                disabled={!connected || pending}
                onClick={() => {
                  command('room:leave');
                  setConfirmLeave(false);
                }}
              >
                确认暂离
              </button>
            </div>
          </section>
        </div>
      )}
      {confirmEnd && (
        <div className="modal-backdrop">
          <section className="confirm" role="dialog" aria-modal="true" aria-labelledby="end-title">
            <h2 id="end-title">提前结束这一将？</h2>
            <p>
              此操作会立即结束所有人的本将牌局。已结算分数保留，当前未完成的手牌不追加胡牌分。结果会标注为提前结束。
            </p>
            <div className="buttons">
              <button onClick={() => setConfirmEnd(false)}>继续打牌</button>
              <button
                className="danger"
                disabled={!connected || pending}
                onClick={() => {
                  command('room:end');
                  setConfirmEnd(false);
                }}
              >
                确认结束
              </button>
            </div>
          </section>
        </div>
      )}
      {room && <footer>南京麻将 · 敞开头好友局</footer>}
    </main>
  );
}
