import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type {
  ActionChoice,
  PlayerGameView,
  PublicScoreLine,
  RoomView,
} from '@nanjing-mahjong/shared-types';
import { MahjongTile } from './MahjongTile';
import { BotAvatar } from './BotAvatar';
import { currentHandResult } from './current-hand-result';
import { HandResult } from './HandResult';
import { HorseTiles, HongWaits } from './HongzhongTiles';
import { tableStatus } from './table-status';
import { TableNotification } from './TableNotification';
import type { TableNotice } from './table-notifications';
import { TableHistory } from './TableHistory';
import { TableTools } from './TableTools';
import { TableRules } from './TableRules';
import { TableActions } from './TableActions';
import type { TableHistoryState } from './table-history';
import { SoundSettings } from './SoundSettings';
import { latestDiscardTile } from './table-feedback';
import type { SoundMode, TableFeedback } from './table-feedback';
import type { TableBroadcast } from './table-broadcasts';
import { TableBroadcastDelta, TableBroadcastText } from './TableBroadcast';
import { relativeSeat, roomModeName } from './room-mode';
import jinlingArt from './assets/jinling-table.svg?url&no-inline';

const winds = ['东', '南', '西', '北'];
const meldNames: Record<string, string> = {
  peng: '碰',
  'ming-gang': '明杠',
  'an-gang': '暗杠',
  'bu-gang': '补杠',
};
function Meld({
  meld,
  seat,
  matching,
  playerCount = 4,
  feedback,
}: {
  feedback?: TableFeedback;
  meld: PlayerGameView['melds'][number];
  seat: number;
  matching: string | null;
  playerCount?: number;
}) {
  const claimed =
    meld.claimedTileIndex === undefined ? undefined : meld.tiles[meld.claimedTileIndex];
  const other = meld.tiles.filter((_, index) => index !== meld.claimedTileIndex);
  const from =
    meld.fromSeat === undefined ? 0 : playerCount === 2 ? 2 : (meld.fromSeat - seat + 4) % 4;
  const calls = claimed && from !== 0;
  const upgrade = meld.kind === 'bu-gang' && calls ? other.pop() : undefined;
  const content = (calls ? other : meld.tiles).map((tile) => ({ tile, called: false }));
  if (calls) {
    const claimPosition = [0, meld.kind === 'ming-gang' ? 3 : 2, 1, 0][from]!;
    content.splice(claimPosition, 0, { tile: claimed, called: true });
  }
  const reserveUpgrade = calls && (meld.kind === 'peng' || upgrade);
  const upgradeSlot = reserveUpgrade && (
    <span className="meld-slot meld-extra" aria-hidden={!upgrade}>
      {upgrade && <MahjongTile tile={upgrade} small highlight={matching === upgrade.label} />}
    </span>
  );
  const source = calls && (playerCount === 2 ? '对手' : `${winds[meld.fromSeat!]}位`);
  return (
    <div
      className="meld"
      data-feedback-id={feedback?.id}
      data-meld-kind={meld.kind}
      data-source={calls ? from : undefined}
      aria-label={
        meld.kind === 'an-gang'
          ? `暗杠 ${meld.tiles[0]?.label ?? ''}`
          : `${meldNames[meld.kind] ?? meld.kind}${source ? `，来自${source}` : ''}`
      }
    >
      {from === 1 && !upgrade && upgradeSlot}
      <div
        className={`meld-visible${feedback ? ' meld-arrival feedback-target' : ''}${feedback?.meldKind === 'peng' ? ' peng-arrival' : ''}`}
      >
        {from === 1 && upgrade && upgradeSlot}
        {content.map(({ tile, called }, index) => (
          <span className={called ? 'meld-slot called' : 'meld-slot'} key={index}>
            {meld.kind === 'an-gang' && (index === 0 || index === content.length - 1) ? (
              <span className="tile-back" role="img" aria-label="牌背" />
            ) : (
              <MahjongTile tile={tile} small highlight={matching === tile.label} />
            )}
          </span>
        ))}
        {from !== 1 && upgrade && upgradeSlot}
      </div>
      {from !== 1 && !upgrade && upgradeSlot}
    </div>
  );
}
function PlayerOpen({
  player,
  matching,
  feedback,
  playerCount = 4,
}: {
  player: PlayerGameView;
  matching: string | null;
  feedback?: TableFeedback;
  playerCount?: number;
}) {
  const cue = feedback?.kind === 'meld' && feedback.seat === player.seat ? feedback : undefined;
  return (
    <div className="player-open" aria-label={`${player.name}的公开牌区`}>
      {player.flowers.length > 0 && (
        <div className="owned-flowers" role="group" aria-label="花牌">
          <div className="flower-tiles">
            {player.flowers.map((tile, index) => (
              <span className="meld-slot" key={index}>
                <MahjongTile tile={tile} small />
              </span>
            ))}
          </div>
        </div>
      )}
      {player.melds.length > 0 && (
        <div className="owned-melds">
          <div className="meld-zone">
            {player.melds.map((meld, i) => (
              <Meld
                key={i}
                feedback={cue?.meldIndex === i && cue.meldKind === meld.kind ? cue : undefined}
                meld={meld}
                seat={player.seat}
                matching={matching}
                playerCount={playerCount}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
function StandingHand({
  player,
  relative,
  duo,
}: {
  player: PlayerGameView;
  relative: number;
  duo: boolean;
}) {
  const across = relative === 2;
  const shape = across ? 'across' : 'side';
  const back = across && !duo ? 'across-floral' : shape;
  const drawn = player.hasDrawnTile === true && player.handCount > 0;
  const regular = player.handCount - Number(drawn);
  const pitch = across ? 20 : 16;
  const positions = Array.from({ length: player.handCount }, (_, index) => {
    const isDraw = drawn && index === regular;
    const distance = (index - (regular - 1) / 2 + (isDraw ? 0.9 : 0)) * pitch;
    const x = across ? -distance : 0;
    const y = across ? 0 : relative === 1 ? -distance : distance;
    return {
      index,
      isDraw,
      transform: `translate(${x} ${y})${relative === 1 ? ' scale(-1 1)' : ''}`,
    };
  });
  if (relative === 1 || across) positions.reverse();
  return (
    <svg
      className="opponent-hand standing-hand"
      viewBox={across ? '-200 -34 400 42' : '-14 -140 28 280'}
      role="img"
      aria-label={`${player.name}有 ${player.handCount} 张手牌${drawn ? '，含新摸牌' : ''}`}
    >
      <g className="standing-feet" aria-hidden="true">
        {positions.map(({ index, transform }) => (
          <use key={index} href={`${jinlingArt}#foot-${shape}`} transform={transform} />
        ))}
      </g>
      {positions.map(({ index, isDraw, transform }) => (
        <use
          className={isDraw ? 'tile-back drawn-back' : 'tile-back'}
          key={index}
          href={`${jinlingArt}#upright-${back}`}
          transform={transform}
          aria-hidden="true"
        />
      ))}
    </svg>
  );
}
function RevealedHand({
  hand,
  small = false,
}: {
  hand: NonNullable<PublicScoreLine['winningHand']>;
  small?: boolean;
}) {
  return (
    <>
      {hand.concealed.map((tile, index) => (
        <MahjongTile key={index} tile={tile} small={small} />
      ))}
      <span className="winning-face" aria-label={`胡张：${hand.winningTile.label}`}>
        <MahjongTile tile={hand.winningTile} small={small} />
      </span>
    </>
  );
}
function PlayerBadge({
  player,
  relative,
  dealer,
  won,
  active,
  self,
  duo = false,
  broadcast,
  scoreBroadcast,
}: {
  player: PlayerGameView;
  relative: number;
  dealer: boolean;
  won: boolean;
  active: boolean;
  self: boolean;
  duo?: boolean;
  broadcast?: TableBroadcast;
  scoreBroadcast?: TableBroadcast;
}) {
  return (
    <article
      className={`player-badge badge--${relative} ${active ? 'active' : ''} ${!player.connected ? 'offline' : ''}`}
      aria-label={`${player.name}，${duo ? (self ? '你' : '对手') : `${winds[player.seat]}位`}，${player.score}分`}
    >
      {won ? (
        duo ? (
          <span className="win-mark">胡</span>
        ) : (
          <div className="winner-badge">
            <span className="win-mark">胡</span>
            <span className="seat-wind">{winds[player.seat]}</span>
          </div>
        )
      ) : (
        <div className="player-avatar" aria-hidden="true">
          {duo && player.botVersion ? (
            <BotAvatar />
          ) : (
            <>
              <svg viewBox="0 0 64 64">
                <use href={`${jinlingArt}#av${player.seat}`} />
              </svg>
              {!duo && <span className="seat-wind">{winds[player.seat]}</span>}
              {duo && <i className={player.connected ? 'presence online' : 'presence'} />}
            </>
          )}
        </div>
      )}
      <div className="player-identity">
        {duo ? (
          <>
            <strong title={player.name}>
              {player.name}
              {self && <small>你</small>}
            </strong>
            <div className="player-tags">
              <span>{self ? '你' : '对手'}</span>
              {dealer && <em>庄</em>}
              {player.diHu && <em>地胡</em>}
              {(!player.botVersion || active) && (
                <span>{!player.connected ? '离线' : active ? '行动中' : '在线'}</span>
              )}
              <span>{player.handCount}张</span>
            </div>
          </>
        ) : (
          <>
            <div
              className="seat-name"
              data-versioned-bot={
                (player.botVersion && player.name.endsWith(player.botVersion)) || undefined
              }
            >
              <strong title={player.name}>{player.name}</strong>
              {player.botVersion && (
                <span className="bot-mark" role="img" aria-label="人机">
                  <BotAvatar />
                </span>
              )}
              {dealer && <em className="dealer-seal">庄</em>}
            </div>
            <div className="seat-state">
              {player.diHu && <em>地胡</em>}
              {!player.connected ? (
                <span>离线</span>
              ) : (
                active && !self && !broadcast && !scoreBroadcast && <span>行牌中</span>
              )}
            </div>
          </>
        )}
        <b>
          {player.score.toLocaleString()}
          <small>分</small>
        </b>
        {!duo && <span className="hand-count">{player.handCount}张</span>}
      </div>
      {(broadcast || scoreBroadcast?.changes?.some(({ seat }) => seat === player.seat)) && (
        <div className="seat-broadcast">
          <TableBroadcastText cue={broadcast} />
          <TableBroadcastDelta cue={scoreBroadcast} seat={player.seat} />
        </div>
      )}
    </article>
  );
}
export function MahjongTable({
  room,
  revealedSeats = null,
  connected,
  pending,
  confirmationUnknown = false,
  notification,
  history = null,
  onAction,
  readable,
  onRoomOptions,
  onNextHand,
  soundMode = 'xiaoxiao',
  onSoundModeChange,
  feedback,
  broadcasts = [],
}: {
  room: RoomView;
  revealedSeats?: number[] | null;
  connected: boolean;
  pending: boolean;
  confirmationUnknown?: boolean;
  notification?: TableNotice;
  history?: TableHistoryState | null;
  onAction: (choice: ActionChoice) => void;
  readable: (value: string) => string;
  onRoomOptions?: () => void;
  onNextHand?: () => void;
  soundMode?: SoundMode;
  onSoundModeChange?: (mode: SoundMode) => void;
  feedback?: TableFeedback;
  broadcasts?: TableBroadcast[];
}) {
  const viewport = useRef<HTMLElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  const helpClose = useRef<HTMLButtonElement>(null);
  const reopenResult = useRef<HTMLButtonElement>(null);
  const handPress = useRef<{ x: number; y: number; moved: boolean }>(null);
  const sealPress = useRef<{ x: number; y: number; time: number; navigation: boolean }>(null);
  const hong = room.ruleSetId === 'hongzhong';
  const duo = room.ruleSetId === 'nanjing-open-duo';
  useLayoutEffect(() => {
    const node = board.current;
    if (!node) return;
    const fit = () => {
      const scale = Math.min(
        node.clientWidth / (duo ? 1320 : 1366),
        node.clientHeight / (duo ? 700 : 768),
      );
      node.style.setProperty('--jinling-scale', String(scale > 0 ? scale : 1));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [duo]);
  const racks = room.players.flatMap((player) =>
    player?.rack ? [{ seat: player.seat, tile: player.rack }] : [],
  );
  const round = Math.ceil(room.effectiveTurn / room.players.length);
  const [selected, setSelected] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [hideResult, setHideResult] = useState(false);
  const [fullScreenError, setFullScreenError] = useState<'enter' | 'exit' | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const canFullscreen =
    typeof document !== 'undefined' &&
    typeof document.documentElement.requestFullscreen === 'function' &&
    document.fullscreenEnabled !== false;
  const standalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true);
  const dismissFullscreenNotice = () => {
    setFullScreenError(null);
    if (!duo) menuTrigger.current?.focus({ preventScroll: true });
  };
  const fullscreenNotice = fullScreenError && (
    <div className="fullscreen-error" role="status">
      {fullScreenError === 'exit' ? (
        '请先退出全屏，再打开房间选项'
      ) : duo ? (
        '浏览器暂不支持全屏，可手动横置手机或在普通页面继续打牌'
      ) : standalone ? (
        '已在独立窗口打开，暂时无法进入系统全屏，可横置手机继续打牌。'
      ) : (
        <>
          <strong>浏览器暂时无法全屏，可手动横置继续打牌。</strong>
          <p>
            iPhone 想隐藏 Safari 工具栏？开局前点「分享」→「添加到主屏幕」。如有「作为网页 App
            打开」，请开启后点「添加」。
          </p>
          <p>从主屏幕图标进入后再开局，两个窗口的登录状态可能不同。</p>
        </>
      )}
      <button autoFocus={!duo} onClick={dismissFullscreenNotice}>
        知道了
      </button>
    </div>
  );
  useEffect(() => {
    const update = () => {
      const active = document.fullscreenElement;
      setIsFullscreen(
        Boolean(
          active &&
          (active === viewport.current || active === viewport.current?.closest('.app-viewport')),
        ),
      );
    };
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    if (help) helpClose.current?.focus();
  }, [help]);
  useEffect(() => {
    if (hideResult) reopenResult.current?.focus();
  }, [hideResult]);
  const self = room.players[room.self];
  const hand = self?.hand ?? [];
  const enabled = connected && !pending && !confirmationUnknown && !room.paused && !room.result;
  const turnSeat = !duo && enabled && room.phase === 'waiting-for-discard' ? room.current : null;
  const turnDirection = turnSeat === null ? null : relativeSeat(room, turnSeat);
  const discards = room.actions.choices.filter((choice) => choice.kind === 'discard');
  const discard = discards.find((choice) => choice.token === selected);
  const selectedTile = discard && self?.hand?.find((tile) => tile.id === discard.tileId);
  const waits = discard ? discard.waits : self?.waits;
  useEffect(() => {
    if (selected && (!selectedTile || !enabled)) setSelected('');
  }, [selected, selectedTile, enabled]);
  const drawn = hand.find((t) => t.id === self?.drawnTileId);
  const sortedHand = drawn ? [...hand.filter((t) => t.id !== drawn.id), drawn] : hand;
  const matching = enabled ? (hovered ?? selectedTile?.label ?? null) : null;
  const canDiscard = discards.length > 0;
  const otherChoices = room.actions.choices.filter((choice) => choice.kind !== 'discard');
  const hasSeals = otherChoices.length > 0 && room.phase !== 'waiting-for-di-hu-decision';
  const latestDiscard =
    room.responseWindow?.source !== 'bu-gang' ? latestDiscardTile(room) : undefined;
  const clearSelection = () => {
    setSelected('');
    setHovered(null);
  };
  const act = (choice: ActionChoice) => {
    if (!enabled) return;
    clearSelection();
    onAction(choice);
  };
  const status = tableStatus(room, connected, pending, confirmationUnknown);
  const currentFeedback = feedback?.hand === room.hand ? feedback : undefined;
  const showingResult = Boolean(room.result && !hideResult && !revealedSeats);
  const reviewing = !duo && !!room.result && hideResult;
  const winners = reviewing || revealedSeats ? currentHandResult(room).winnerScores : [];
  const horses = hong && revealedSeats ? winners[0]?.score?.codes : undefined;
  const winnerSeats = revealedSeats ?? winners.map(({ seat }) => seat);
  const handForWinner = (seat: number) =>
    winnerSeats.includes(seat)
      ? winners.find((winner) => winner.seat === seat)?.score?.winningHand
      : undefined;
  const selfReveal = handForWinner(room.self);
  const displayedCount = selfReveal ? selfReveal.concealed.length + 1 : sortedHand.length;
  const centralBroadcast = broadcasts.find((cue) => cue.seat === undefined);
  const scoreBroadcast = broadcasts.find((cue) => cue.changes);
  const turnBanner = (
    <div className={`turn-banner ${canDiscard && enabled ? 'your-turn' : ''}`}>
      <i />
      <span title={status.title}>{status.title}</span>
    </div>
  );
  const actionContext = (
    <>
      <div className={status.title ? 'action-hint' : undefined} role="status">
        {status.title && turnBanner}
      </div>
      {selectedTile && enabled && (
        <button type="button" onClick={clearSelection}>
          取消选择
        </button>
      )}
    </>
  );
  const closeHelp = () => {
    setHelp(false);
    (duo ? helpTrigger : menuTrigger).current?.focus();
  };
  async function fullScreen() {
    const touchViewport = viewport.current?.closest('.app-viewport--touch');
    try {
      setFullScreenError(null);
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (!duo && !canFullscreen) {
        setFullScreenError('enter');
        return;
      }
      const target = touchViewport ?? viewport.current;
      await target?.requestFullscreen();
    } catch {
      setFullScreenError(document.fullscreenElement ? 'exit' : 'enter');
      return;
    }
    if (!touchViewport) return;
    const orientation = screen.orientation as
      | (ScreenOrientation & {
          lock?: (value: 'landscape') => Promise<void>;
        })
      | undefined;
    await orientation?.lock?.('landscape').catch(() => {});
  }
  async function roomOptions() {
    try {
      if (document.fullscreenElement === viewport.current) await document.exitFullscreen();
      onRoomOptions?.();
    } catch {
      setFullScreenError('exit');
    }
  }
  const tools = (
    <>
      <span className="table-room">房间 {room.id}</span>
      {onSoundModeChange && <SoundSettings mode={soundMode} onChange={onSoundModeChange} />}
      {duo && <TableHistory history={history} />}
      {onRoomOptions && <button onClick={() => void roomOptions()}>房间选项</button>}
      <button
        type="button"
        ref={helpTrigger}
        aria-haspopup="dialog"
        aria-expanded={help}
        onClick={() => setHelp(true)}
      >
        规则说明
      </button>
      {!duo && !isFullscreen && !canFullscreen && standalone ? (
        <span className="standalone-status">已在独立窗口打开</span>
      ) : (
        <button type="button" className="fullscreen-toggle" onClick={() => void fullScreen()}>
          {isFullscreen ? '退出全屏' : duo || canFullscreen ? '全屏' : '全屏帮助'}
        </button>
      )}
    </>
  );
  const content = (
    <>
      <div
        className="table-toolbar"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          const panel = (event.target as HTMLElement).closest<HTMLDetailsElement>(
            '.table-history[open]',
          );
          if (panel) {
            event.preventDefault();
            panel.open = false;
            panel.querySelector('summary')?.focus();
          }
        }}
      >
        {duo ? (
          tools
        ) : (
          <TableTools connected={connected} history={history} trigger={menuTrigger}>
            {tools}
          </TableTools>
        )}
      </div>
      <div
        style={duo ? undefined : ({ '--hand-count': displayedCount } as CSSProperties)}
        className={`table-board${hasSeals ? ' has-action-seals' : ''}`}
        ref={board}
      >
        <div className="table-stage" data-reviewing={reviewing || undefined}>
          <svg className="jinling-water" viewBox="0 0 300 100" aria-hidden="true">
            <use href={`${jinlingArt}#river-art`} />
          </svg>
          <svg
            className="jinling-water jinling-water--right"
            viewBox="0 0 300 100"
            aria-hidden="true"
          >
            <use href={`${jinlingArt}#river-art`} />
          </svg>
          <div className="jinling-title">
            <span>{duo ? '南京麻将' : '金陵牌室'}</span>
            <h2>{roomModeName(room)}</h2>
            {hong ? (
              <small>
                第{room.hand}/{room.totalEffectiveDealerTurns}把 · 10分底
              </small>
            ) : (
              <small>
                第 {round} 圈 · 第 {room.effectiveTurn} / {room.totalEffectiveDealerTurns} 庄
                {room.effectiveTurn === room.totalEffectiveDealerTurns ? ' · 末庄' : ''}
                {!duo && (
                  <>
                    {' '}
                    ·{' '}
                    <span role="heading" aria-level={2}>
                      第 {room.hand} 手
                    </span>
                  </>
                )}
              </small>
            )}
          </div>
          <TableNotification notice={notification} />
          <div className="seat-layout">
            {room.players.map((player, seat) => {
              if (!player) return null;
              const revealed = handForWinner(seat);
              const relative = relativeSeat(room, seat);
              const active =
                seat === turnSeat ||
                (enabled && seat === room.self && room.actions.choices.length > 0);
              const robSource =
                room.responseWindow?.source === 'bu-gang' && room.responseWindow.actorSeat === seat;
              const count = player.discards.length;
              const origin = currentFeedback?.fromRiver;
              const showOrigin =
                origin?.seat === seat &&
                origin.count === count &&
                origin.revision === room.revision;
              const layoutCount = count + Number(showOrigin);
              const columns = duo ? 16 : layoutCount <= 24 ? 8 : layoutCount <= 30 ? 10 : 12;
              return (
                <div
                  key={seat}
                  className={`seat-region seat-region--${relative}${robSource ? ' response-source jinling-rob-source' : ''}`}
                  data-seat={seat}
                >
                  <PlayerBadge
                    player={player}
                    relative={relative}
                    dealer={seat === room.dealer}
                    won={winnerSeats.includes(seat)}
                    active={active}
                    self={seat === room.self}
                    duo={duo}
                    broadcast={
                      showingResult || revealedSeats
                        ? undefined
                        : broadcasts.find((cue) => cue.seat === seat)
                    }
                    scoreBroadcast={showingResult || revealedSeats ? undefined : scoreBroadcast}
                  />
                  {relative !== 0 && revealed ? (
                    <div
                      className="opponent-hand revealed-hand"
                      aria-label={`${player.name}的胡牌牌面`}
                    >
                      <RevealedHand hand={revealed} small />
                    </div>
                  ) : (
                    relative !== 0 && <StandingHand player={player} relative={relative} duo={duo} />
                  )}
                  <div
                    className={
                      relative === 0 ? 'self-open' : `opponent-station station--${relative}`
                    }
                    data-owner={seat}
                  >
                    <PlayerOpen
                      player={player}
                      matching={matching}
                      feedback={currentFeedback}
                      playerCount={room.players.length}
                    />
                  </div>
                  <div
                    className={`river river--${relative}`}
                    data-relative={relative}
                    aria-label={`${player.name}的弃牌`}
                  >
                    <div
                      className="discard-grid"
                      style={
                        {
                          '--columns': columns,
                          '--rows': Math.max(duo ? 3 : 2, Math.ceil(layoutCount / columns)),
                        } as CSSProperties
                      }
                    >
                      {player.discards.map((tile) => (
                        <MahjongTile
                          key={tile.id}
                          tile={tile}
                          small
                          highlight={matching === tile.label}
                          latest={tile.id === latestDiscard?.id}
                          feedbackId={
                            currentFeedback?.kind === 'discard' &&
                            currentFeedback.seat === seat &&
                            currentFeedback.tileId === tile.id
                              ? currentFeedback.id
                              : undefined
                          }
                        />
                      ))}
                      {showOrigin && (
                        <span
                          key={`origin-${currentFeedback?.id}`}
                          aria-hidden="true"
                          className="peng-origin"
                        />
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {!showingResult && !revealedSeats && centralBroadcast && (
            <div className="table-central-broadcast">
              <TableBroadcastText cue={centralBroadcast} />
            </div>
          )}
          <div
            className="table-center"
            aria-label={
              hong
                ? `第${room.hand}把，余${room.remaining}张`
                : `第${room.hand}手，第${room.effectiveTurn}有效庄次，第${round}圈，余${room.remaining}张`
            }
          >
            {(duo ? [2, 0] : [2, 1, 0, 3]).map((relative) => (
              <span
                key={relative}
                className={`jinling-wind jinling-wind--${relative}${turnDirection === relative ? ' is-current' : ''}`}
                aria-hidden="true"
              >
                {duo ? (relative === 0 ? '你' : '对手') : winds[(room.self + relative) % 4]}
              </span>
            ))}
            {racks.length > 0 && (
              <div className="global-racks" role="group" aria-label="全球架牌">
                <strong>全球架牌</strong>
                <div className="rack-faces">
                  {racks.map(({ seat, tile }) => (
                    <span key={seat}>
                      {duo ? (seat === room.self ? '你' : '对手') : `${winds[seat]}位`}
                      <MahjongTile tile={tile} small />
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="table-hand-info">
              {duo && <h2 className="table-hand-label">第 {room.hand} 手</h2>}
              {room.remainingFlowers !== undefined && (
                <small className="remaining-flowers">余花 {room.remainingFlowers}</small>
              )}
            </div>
            <strong className="remaining-tiles">
              {room.remaining}
              <small>余牌</small>
            </strong>

            {duo && (
              <span className="jinling-dealer" title={room.players[room.dealer]?.name}>
                {room.players[room.dealer]?.name ?? (room.self === room.dealer ? '你' : '对手')}
                坐庄
              </span>
            )}
          </div>
          {duo && latestDiscard && (
            <div className="last-discard-note">
              <span className="last-discard-tile">
                <MahjongTile tile={latestDiscard} small />
              </span>
              最新弃牌 <b>{latestDiscard.label}</b>
            </div>
          )}
          {!!horses?.length && <HorseTiles codes={horses} reveal />}
          {hong && enabled && !!waits?.length && (
            <HongWaits tiles={waits} discard={selectedTile?.label} />
          )}
          <div className="hand-area">
            <div
              className={selfReveal ? 'hand revealed-hand' : 'hand'}
              aria-label="你的手牌"
              onPointerDown={(event) => {
                handPress.current = { x: event.clientX, y: event.clientY, moved: false };
              }}
              onPointerMove={(event) => {
                const start = handPress.current;
                if (
                  event.buttons &&
                  start &&
                  Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8
                )
                  start.moved = true;
              }}
              onPointerCancel={() => {
                if (handPress.current) handPress.current.moved = true;
              }}
              onKeyDown={(event) => {
                if (event.repeat && (event.key === 'Enter' || event.key === ' '))
                  event.preventDefault();
              }}
            >
              {selfReveal ? (
                <RevealedHand hand={selfReveal} />
              ) : (
                sortedHand.map((tile) => {
                  const choice = discards.find((action) => action.tileId === tile.id);
                  const isSelected = enabled && selectedTile?.id === tile.id;
                  return (
                    <MahjongTile
                      key={tile.id}
                      tile={tile}
                      selected={isSelected}
                      ready={hong && enabled && !!choice?.waits?.length}
                      drawn={tile.id === drawn?.id}
                      onClick={(event) => {
                        if (!choice || !enabled || (event.detail > 0 && handPress.current?.moved))
                          return;
                        if (isSelected) act(choice);
                        else setSelected(choice.token);
                      }}
                      onHover={setHovered}
                      disabled={!enabled || !choice}
                    />
                  );
                })
              )}
            </div>
          </div>
          <div className="action-bar" style={revealedSeats ? { visibility: 'hidden' } : undefined}>
            {hasSeals ? (
              <TableActions
                key={[
                  room.id,
                  room.self,
                  room.hand,
                  room.revision,
                  enabled,
                  ...otherChoices.map((choice) => choice.token),
                ].join(':')}
                choices={otherChoices}
                enabled={enabled}
                act={act}
              >
                {actionContext}
              </TableActions>
            ) : (
              <>
                {actionContext}
                {otherChoices.map((choice) => (
                  <button
                    key={choice.token}
                    className={choice.kind === 'pass' ? 'pass-action' : undefined}
                    data-kind={choice.kind}
                    disabled={!enabled}
                    onClick={() => act(choice)}
                  >
                    {choice.label}
                  </button>
                ))}
              </>
            )}
          </div>
          {room.result && hideResult && (
            <button
              className="reopen-result"
              ref={reopenResult}
              onClick={() => setHideResult(false)}
            >
              查看本局结算 ·{' '}
              {connected && !room.paused
                ? room.nextHandSeconds === null
                  ? '本手已结束'
                  : `${room.nextHandSeconds}s`
                : '等待恢复'}
            </button>
          )}
          {duo && fullscreenNotice}
        </div>
        {!duo && fullscreenNotice}
        {help && (
          <div
            className="rules-dialog"
            role="dialog"
            aria-label="规则说明"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeHelp();
              }
            }}
          >
            <div className="rules-dialog-header">
              <h3>{hong ? '红中麻将计分' : duo ? '双人和四人怎么计分' : '四人敞开头计分'}</h3>
              <button
                type="button"
                className="help-close"
                ref={helpClose}
                onClick={closeHelp}
                aria-label="关闭规则说明"
              >
                ×
              </button>
            </div>
            <TableRules duo={duo} hong={hong} />
          </div>
        )}
        {showingResult && (
          <HandResult
            room={room}
            connected={connected}
            pending={pending}
            confirmationUnknown={confirmationUnknown}
            hint={status.hint}
            readable={readable}
            onNextHand={onNextHand}
            onClose={() => setHideResult(true)}
            feedbackId={currentFeedback?.kind === 'result' ? currentFeedback.id : undefined}
            broadcasts={broadcasts}
          />
        )}
      </div>
    </>
  );
  return (
    <section
      className={`table table--game table--jinling${duo ? ' table--duo' : ' table--immersive'}`}
      aria-label="麻将桌"
      ref={viewport}
      onClickCapture={(event) => {
        if (!event.detail) return;
        const { clientX: x, clientY: y, timeStamp: time } = event;
        const previous = sealPress.current;
        const seal = (event.target as Element).closest<HTMLButtonElement>('.action-seal');
        if (
          !seal?.dataset.navigation &&
          previous &&
          (previous.navigation || event.detail > 1) &&
          time - previous.time < 350 &&
          Math.hypot(x - previous.x, y - previous.y) < 10
        ) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (seal) sealPress.current = { x, y, time, navigation: !!seal.dataset.navigation };
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        if (fullScreenError && !duo) dismissFullscreenNotice();
        else clearSelection();
      }}
    >
      <div className="table-frame">{content}</div>
    </section>
  );
}
