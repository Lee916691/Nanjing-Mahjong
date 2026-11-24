import type { TableBroadcast } from './table-broadcasts';

export function TableBroadcastText({ cue }: { cue?: TableBroadcast }) {
  return cue ? (
    <span
      key={cue.id}
      className="table-broadcast"
      data-broadcast={cue.id}
      role={cue.live ? 'status' : undefined}
      aria-hidden={cue.live ? undefined : true}
    >
      {cue.text}
    </span>
  ) : null;
}

export function TableBroadcastDelta({ cue, seat }: { cue?: TableBroadcast; seat: number }) {
  const delta = cue?.changes?.find((change) => change.seat === seat)?.delta;
  if (!delta) return null;
  return (
    <span
      key={cue?.id}
      className={`table-broadcast-delta ${delta > 0 ? 'positive' : 'negative'}`}
      data-score-seat={seat}
    >
      {delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`}
    </span>
  );
}
