import { useEffect, useRef, useState } from 'react';
import type { ActionChoice, PlayerGameView, RoomView } from '@nanjing-mahjong/shared-types';
import { MahjongTile } from './MahjongTile';
import { HandResult } from './HandResult';
import { tableStatus } from './table-status';
import { TableNotification } from './TableNotification';
import type { TableNotice } from './table-notifications';
import { TableHistory } from './TableHistory';
import type { TableHistoryState } from './table-history';
import { SoundToggle } from './SoundToggle';
import type { TableFeedback } from './table-feedback';
import type { TableBroadcast } from './table-broadcasts';
import { TableBroadcastDelta, TableBroadcastText } from './TableBroadcast';
import { relativeSeat } from './room-mode';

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
}: {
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
  const claimPosition = from === 3 ? 0 : from === 2 ? 1 : 2;
  const upgrade = meld.kind === 'bu-gang' && claimed ? other.pop() : undefined;
  const content = other.map((t) => ({ tile: t, called: false }));
  if (claimed)
    content.splice(Math.min(claimPosition, content.length), 0, { tile: claimed, called: true });
  return (
    <div
      className="meld"
      aria-label={
        meld.kind === 'an-gang'
          ? `暗杠 ${meld.tiles[0]?.label ?? ''}`
          : (meldNames[meld.kind] ?? meld.kind)
      }
    >
      {content.map(({ tile, called }, index) => (
        <span className={called ? 'meld-slot called' : 'meld-slot'} key={index}>
          {meld.kind === 'an-gang' && (index === 0 || index === content.length - 1) ? (
            <span className="tile-back" role="img" aria-label="牌背" />
          ) : (
            <MahjongTile tile={tile} small highlight={matching === tile.label} />
          )}
          {called && upgrade && (
            <span className="added-kong">
              <MahjongTile tile={upgrade} small highlight={matching === upgrade.label} />
            </span>
          )}
        </span>
      ))}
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
  return (
    <div className="player-open" aria-label={`${player.name}的公开牌区`}>
      <div className="owned-flowers">
        <span className="owned-label">
          花牌 <b>{player.flowers.length}</b>
        </span>
        <div className="flower-tiles">
          {player.flowers.length ? (
            player.flowers.map((tile, index) => <MahjongTile key={index} tile={tile} small />)
          ) : (
            <span className="open-empty">暂无花牌</span>
          )}
        </div>
      </div>
      <div className="owned-melds">
        <span className="owned-label">碰 / 杠</span>
        <div
          className={`meld-zone ${feedback?.kind === 'meld' && feedback.seat === player.seat ? 'feedback-target' : ''}`}
          data-feedback-id={
            feedback?.kind === 'meld' && feedback.seat === player.seat ? feedback.id : undefined
          }
        >
          {player.melds.length ? (
            player.melds.map((meld, i) => (
              <Meld
                key={i}
                meld={meld}
                seat={player.seat}
                matching={matching}
                playerCount={playerCount}
              />
            ))
          ) : (
            <span className="open-empty">暂无副露</span>
          )}
        </div>
      </div>
      {player.rack && (
        <div className="rack-marker">
          <span>架牌</span>
          <MahjongTile tile={player.rack} small />
        </div>
      )}
    </div>
  );
}
function PlayerBadge({
  player,
  relative,
  dealer,
  active,
  self,
  duo = false,
  broadcast,
  scoreBroadcast,
}: {
  player: PlayerGameView;
  relative: number;
  dealer: boolean;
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
      <div className="player-avatar" aria-hidden="true">
        {player.name.slice(0, 1)}
        <i className={player.connected ? 'presence online' : 'presence'} />
      </div>
      <div className="player-identity">
        <strong title={player.name}>
          {player.name}
          {self && <small>你</small>}
        </strong>
        <div className="player-tags">
          <span>{duo ? (self ? '你' : '对手') : `${winds[player.seat]}位`}</span>
          {dealer && <em>庄</em>}
          {player.diHu && <em>地胡</em>}
          <span>{!player.connected ? '离线' : active ? '行动中' : '在线'}</span>
          {!self && <span>{player.handCount}张</span>}
        </div>
        <b>
          {player.score.toLocaleString()}
          <small>分</small>
        </b>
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
  connected,
  pending,
  confirmationUnknown = false,
  notification,
  history = null,
  onAction,
  readable,
  onRoomOptions,
  onNextHand,
  soundMuted = true,
  onToggleSound,
  feedback,
  broadcasts = [],
}: {
  room: RoomView;
  connected: boolean;
  pending: boolean;
  confirmationUnknown?: boolean;
  notification?: TableNotice;
  history?: TableHistoryState | null;
  onAction: (choice: ActionChoice) => void;
  readable: (value: string) => string;
  onRoomOptions?: () => void;
  onNextHand?: () => void;
  soundMuted?: boolean;
  onToggleSound?: () => void;
  feedback?: TableFeedback;
  broadcasts?: TableBroadcast[];
}) {
  const viewport = useRef<HTMLElement>(null);
  const board = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDetailsElement>(null);
  const helpClose = useRef<HTMLButtonElement>(null);
  const reopenResult = useRef<HTMLButtonElement>(null);
  const handPress = useRef<{ x: number; y: number; moved: boolean }>(null);
  const duo = room.ruleSetId === 'nanjing-open-duo';
  const round = Math.ceil(room.effectiveTurn / room.players.length);
  const [selected, setSelected] = useState('');
  const [hovered, setHovered] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const [hideResult, setHideResult] = useState(false);
  const [fullScreenError, setFullScreenError] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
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
  const discards = room.actions.choices.filter((choice) => choice.kind === 'discard');
  const discard = discards.find((choice) => choice.token === selected);
  const selectedTile = discard && self?.hand?.find((tile) => tile.id === discard.tileId);
  useEffect(() => {
    if (selected && (!selectedTile || !enabled)) setSelected('');
  }, [selected, selectedTile, enabled]);
  const drawn = hand.find((t) => t.id === self?.drawnTileId);
  const sortedHand = drawn ? [...hand.filter((t) => t.id !== drawn.id), drawn] : hand;
  const matching = enabled ? (hovered ?? selectedTile?.label ?? null) : null;
  const canDiscard = discards.length > 0;
  const latestDiscard = room.responseWindow?.source !== 'bu-gang' ? room.lastDiscard : undefined;
  const latestDiscardId = latestDiscard?.id;
  useEffect(() => {
    if (!latestDiscardId) return;
    const tile = board.current?.querySelector<HTMLElement>('.discard-grid > .latest');
    const river = tile?.parentElement;
    if (river && tile)
      river.scrollTop = Math.max(0, tile.offsetTop + tile.offsetHeight - river.clientHeight + 5);
  }, [latestDiscardId]);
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
  const showingResult = Boolean(room.result && !hideResult);
  const centralBroadcast = broadcasts.find((cue) => cue.seat === undefined);
  const scoreBroadcast = broadcasts.find((cue) => cue.changes);
  const turnBanner = (
    <div className={`turn-banner ${canDiscard && enabled ? 'your-turn' : ''}`} role="status">
      <i />
      {status.title}
    </div>
  );
  const closeHelp = () => {
    setHelp(false);
    tools.current?.querySelector('summary')?.focus();
  };
  async function fullScreen() {
    const touchViewport = viewport.current?.closest('.app-viewport--touch');
    try {
      setFullScreenError('');
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      const target = touchViewport ?? viewport.current;
      await target?.requestFullscreen();
    } catch {
      setFullScreenError('浏览器暂不支持全屏，可手动横置手机或在普通页面继续打牌');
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
      setFullScreenError('请先退出全屏，再打开房间选项');
    }
  }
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
        <span className="table-room">房间 {room.id}</span>
        {onToggleSound && <SoundToggle muted={soundMuted} onToggle={onToggleSound} />}
        <TableHistory history={history} />
        {onRoomOptions && <button onClick={() => void roomOptions()}>房间选项</button>}
        <details
          className="table-menu"
          ref={tools}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.preventDefault();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary>牌桌工具</summary>
          <div>
            <button
              aria-expanded={help}
              onClick={() => {
                setHelp(true);
                if (tools.current) tools.current.open = false;
              }}
            >
              牌面说明
            </button>
            <button onClick={() => void fullScreen()}>{isFullscreen ? '退出全屏' : '全屏'}</button>
          </div>
        </details>
      </div>
      <TableNotification notice={notification} />
      <div className="table-board" ref={board}>
        <div className="table-stage">
          <div className="seat-layout">
            {room.players.map((player, seat) => {
              if (!player) return null;
              const relative = relativeSeat(room, seat);
              const followsCurrent =
                room.phase === 'waiting-for-discard' || room.phase === 'waiting-for-draw';
              const active =
                enabled &&
                ((followsCurrent && room.current === seat) ||
                  (seat === room.self && room.actions.choices.length > 0));
              const responseSource = room.responseWindow?.actorSeat === seat;
              return (
                <div
                  key={seat}
                  className={`seat-region seat-region--${relative}${responseSource ? ' response-source' : ''}`}
                  data-seat={seat}
                >
                  <PlayerBadge
                    player={player}
                    relative={relative}
                    dealer={seat === room.dealer}
                    active={active}
                    self={seat === room.self}
                    duo={duo}
                    broadcast={
                      showingResult ? undefined : broadcasts.find((cue) => cue.seat === seat)
                    }
                    scoreBroadcast={showingResult ? undefined : scoreBroadcast}
                  />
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
                      tabIndex={player.discards.length > 0 ? 0 : undefined}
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
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {!showingResult && centralBroadcast && (
            <div className="table-central-broadcast">
              <TableBroadcastText cue={centralBroadcast} />
            </div>
          )}
          <div
            className="table-center"
            aria-label={`第${room.hand}手，第${room.effectiveTurn}有效庄次，第${round}圈，余${room.remaining}张`}
          >
            <span className="table-progress">
              {duo ? '双人' : '四人'} · 第{room.effectiveTurn}/{room.totalEffectiveDealerTurns}庄
              {room.effectiveTurn === room.totalEffectiveDealerTurns ? ' · 末庄' : ''} · 第{round}圈
            </span>
            <h2 className="table-hand-label">第 {room.hand} 手</h2>
            <strong className="remaining-tiles">
              {room.remaining}
              <small>余牌</small>
            </strong>
            {turnBanner}
          </div>
          {latestDiscard && (
            <div className="last-discard-note">
              <span className="last-discard-tile">
                <MahjongTile tile={latestDiscard} small />
              </span>
              最新弃牌 <b>{latestDiscard.label}</b>
            </div>
          )}
          <div className="hand-area">
            <div
              className="hand"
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
            >
              {sortedHand.map((tile) => {
                const choice = discards.find((action) => action.tileId === tile.id);
                const isSelected = enabled && selectedTile?.id === tile.id;
                return (
                  <MahjongTile
                    key={tile.id}
                    tile={tile}
                    selected={isSelected}
                    drawn={tile.id === drawn?.id}
                    onClick={(event) => {
                      if (!choice || !enabled) return;
                      if (event.detail === 0) {
                        setSelected(choice.token);
                      } else if (!handPress.current?.moved) {
                        if (isSelected) act(choice);
                        else setSelected(choice.token);
                      }
                    }}
                    onHover={setHovered}
                    disabled={!enabled || !choice}
                  />
                );
              })}
            </div>
          </div>
          <div className="action-bar">
            <span className="action-hint">
              {selectedTile && enabled
                ? `${selectedTile.label}已选 · 再点这张牌或按「出牌」`
                : status.hint}
            </span>
            {selectedTile && enabled && (
              <button type="button" onClick={clearSelection}>
                取消选择
              </button>
            )}
            {canDiscard && (
              <button
                className="primary discard-action"
                disabled={!enabled || !selectedTile}
                onClick={() => selectedTile && discard && act(discard)}
              >
                出牌
              </button>
            )}
            {room.actions.choices
              .filter((a) => a.kind !== 'discard')
              .map((choice) => (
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
          {help && (
            <div
              className="tile-help"
              role="dialog"
              aria-label="牌面说明"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  closeHelp();
                }
              }}
            >
              <button
                className="help-close"
                ref={helpClose}
                onClick={closeHelp}
                aria-label="关闭牌面说明"
              >
                ×
              </button>
              <h3>认牌，一眼分明</h3>
              <p>万字、筒点、竹条分别对应万、筒、条。一条以鸟形表示。</p>
              <div className="tile-catalog">
                {(['wan', 'tong', 'tiao'] as const).map((family) => (
                  <div className="catalog-row" key={family}>
                    <span>{{ wan: '万', tong: '筒', tiao: '条' }[family]}</span>
                    <div>
                      {Array.from({ length: 9 }, (_, i) => ({
                        id: `${family}-${i + 1}-1`,
                        label: `${i + 1}${{ wan: '万', tong: '筒', tiao: '条' }[family]}`,
                        family,
                      })).map((tile) => (
                        <MahjongTile key={tile.id} tile={tile} />
                      ))}
                    </div>
                  </div>
                ))}
                <div className="catalog-row">
                  <span>字</span>
                  <div>
                    {['东', '南', '西', '北', '中', '发', '白'].map((label, i) => (
                      <MahjongTile
                        key={label}
                        tile={{ id: `catalog-${i}`, label, family: i < 4 ? 'wind' : 'flower' }}
                      />
                    ))}
                  </div>
                </div>
                <div className="catalog-row">
                  <span>花</span>
                  <div>
                    {['梅', '兰', '竹', '菊', '春', '夏', '秋', '冬'].map((label, i) => (
                      <MahjongTile
                        key={label}
                        tile={{ id: `flower-catalog-${i}`, label, family: 'flower' }}
                      />
                    ))}
                  </div>
                </div>
              </div>
              <p>
                南京敞开头中，<b>中、发、白均作花牌</b>
                ，会放入各家的花牌区。金框表示最新弃牌，横置牌表示碰杠的来源。
              </p>
            </div>
          )}
          {fullScreenError && (
            <div className="fullscreen-error" role="status">
              {fullScreenError}
              <button onClick={() => setFullScreenError('')}>知道了</button>
            </div>
          )}
        </div>
        {room.result && !hideResult && (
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
      className="table table--game"
      aria-label="麻将桌"
      ref={viewport}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) clearSelection();
      }}
    >
      <div className="table-frame">{content}</div>
    </section>
  );
}
