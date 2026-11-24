import type { RoomView } from '@nanjing-mahjong/shared-types';
import { ScoreDetails } from './ScoreDetails';
import { TableBroadcastDelta, TableBroadcastText } from './TableBroadcast';
import type { TableBroadcast } from './table-broadcasts';

export function HandResult({
  room,
  connected,
  pending,
  confirmationUnknown,
  hint,
  readable,
  onNextHand,
  onClose,
  feedbackId,
  broadcasts = [],
}: {
  room: RoomView;
  connected: boolean;
  pending: boolean;
  confirmationUnknown: boolean;
  hint: string;
  readable: (value: string) => string;
  onNextHand?: () => void;
  onClose: () => void;
  feedbackId?: number;
  broadcasts?: TableBroadcast[];
}) {
  const duo = room.ruleSetId === 'nanjing-open-duo';
  const ready = room.nextHandReady ?? [];
  const selfReady = ready.includes(room.self);
  const canConfirm = connected && !pending && !confirmationUnknown && !room.paused;
  const scores = room.scores.filter((score) => score.hand === room.hand);
  const events = room.tableEvents
    .filter((event) => event.hand === room.hand)
    .sort((a, b) => a.sequence - b.sequence);
  const settled = events.filter((event) => event.type === 'hand-settled').at(-1);
  const hu = events.filter((event) => event.type === 'hu');
  const draw = events.filter((event) => event.type === 'draw').at(-1);
  const isDraw = settled ? settled.result === 'draw' : !!draw || room.result === '流局';
  const winners = isDraw
    ? []
    : (settled?.winnerSeats ??
      (hu.length
        ? hu.flatMap((event) => event.winnerSeats)
        : scores.flatMap((score) =>
            score.calculation?.winner === undefined ? [] : [score.calculation.winner],
          )));
  const name = (seat: number) =>
    room.players[seat]?.name ||
    (duo ? `玩家 ${seat + 1}` : `${['东', '南', '西', '北'][seat]}位玩家`);
  const title = isDraw ? '流局' : (settled?.summary ?? hu.at(-1)?.summary ?? room.result);
  const centralBroadcast = broadcasts.find((cue) => cue.seat === undefined);
  const scoreBroadcast = broadcasts.find((cue) => cue.changes);
  const footerHint =
    canConfirm && room.nextHandSeconds !== null
      ? `${room.nextHandSeconds} 秒后自动开始 · 全员确认可立即开始`
      : hint;
  return (
    <div
      className="hand-result"
      role="dialog"
      aria-labelledby="hand-result-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div className="hand-result-content" tabIndex={0} aria-label="本手结算内容">
        <div className="result-broadcast">
          <span className="result-eyebrow">本手结算 · 第 {room.hand} 手</span>
          {centralBroadcast &&
            centralBroadcast.text !== title &&
            centralBroadcast.kind !== 'settled' && <TableBroadcastText cue={centralBroadcast} />}
        </div>
        <h2
          id="hand-result-title"
          className={feedbackId === undefined ? undefined : 'feedback-target'}
          data-feedback-id={feedbackId}
        >
          {title}
        </h2>
        {isDraw && (settled?.summary || draw?.summary) && (
          <p className="result-summary">{settled?.summary ?? draw?.summary}</p>
        )}
        {!isDraw && (
          <div className="result-winners">
            {winners.length ? (
              [...new Set(winners)].map((seat) => {
                const score = scores.find((line) => line.calculation?.winner === seat);
                const method = hu.find((event) => event.winnerSeats.includes(seat))?.summary;
                return (
                  <p key={seat}>
                    胡牌玩家：<strong>{name(seat)}</strong>
                    {(method || settled?.summary) && <span> · {method ?? settled?.summary}</span>}
                    {score && <small>计分摘要：{readable(score.reason)}</small>}
                    <TableBroadcastText
                      cue={broadcasts.find((cue) => cue.kind === 'hu' && cue.seat === seat)}
                    />
                  </p>
                );
              })
            ) : (
              <p>当前快照未提供胡牌玩家或方式</p>
            )}
          </div>
        )}
        <div className={duo ? 'hand-deltas hand-deltas--duo' : 'hand-deltas'}>
          {room.players.map((player, seat) => {
            const delta = settled?.changes.find((change) => change.seat === seat)?.delta;
            return (
              <div
                key={seat}
                data-seat={seat}
                className={room.self === seat ? 'result-self' : undefined}
              >
                <span title={name(seat)}>{name(seat)}</span>
                <small>本手变化</small>
                <strong
                  className={
                    delta === undefined ? '' : delta > 0 ? 'positive' : delta < 0 ? 'negative' : ''
                  }
                >
                  {delta === undefined
                    ? '未提供'
                    : `${delta > 0 ? '+' : ''}${delta} 分（${delta > 0 ? '增加' : delta < 0 ? '减少' : '无变化'}）`}
                </strong>
                <small>累计分：{player ? `${player.score} 分` : '未提供'}</small>
                <TableBroadcastText
                  cue={broadcasts.find((cue) => cue.kind !== 'hu' && cue.seat === seat)}
                />
                <TableBroadcastDelta cue={scoreBroadcast} seat={seat} />
              </div>
            );
          })}
        </div>
        <details className="hand-score-details">
          <summary>查看计分详情 · {scores.length} 项</summary>
          <div className="hand-transfers">
            {scores.length ? (
              scores.map((score, i) => (
                <ScoreDetails
                  key={i}
                  score={score}
                  players={room.players}
                  readable={readable}
                  ruleSetId={room.ruleSetId}
                />
              ))
            ) : (
              <p>当前快照未提供计分明细</p>
            )}
          </div>
        </details>
      </div>
      <div className="result-bottom">
        <span>{footerHint}</span>
        <div className="result-actions">
          <button
            className="primary"
            disabled={!canConfirm || selfReady || !room.nextHandToken}
            onClick={onNextHand}
          >
            {selfReady ? '你已确认' : '确认下一手'} · {ready.length}/{room.players.length}
          </button>
          <button onClick={onClose}>查看牌桌</button>
        </div>
      </div>
    </div>
  );
}
