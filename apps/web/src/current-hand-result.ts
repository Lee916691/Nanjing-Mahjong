import type { RoomView } from '@nanjing-mahjong/shared-types';

export function currentHandResult(room: RoomView) {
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
  const winnerScores = [...new Set(winners)].map((seat) => {
    const awards = scores.filter((score) => score.calculation?.winner === seat);
    return { seat, score: awards.find((score) => score.winningHand) ?? awards[0] };
  });
  return { scores, settled, hu, draw, isDraw, winnerScores };
}
