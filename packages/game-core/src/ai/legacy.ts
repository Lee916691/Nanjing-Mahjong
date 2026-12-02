import type { OrdinaryHandTile } from '../state.js';
// c869322477cc3dad7e3e1fa8eaf7aa5c5587283b, apps/server/src/table.ts
export function legacyDiscard(hand: readonly OrdinaryHandTile[]): OrdinaryHandTile {
  const key = (tile: OrdinaryHandTile) =>
    tile.category === 'wind' ? `wind-${tile.wind}` : `${tile.suit}-${tile.rank}`;
  const counts = new Map<string, number>();
  for (const tile of hand) counts.set(key(tile), (counts.get(key(tile)) ?? 0) + 1);
  const score = (tile: OrdinaryHandTile) => {
    const copies = counts.get(key(tile))!;
    const matching = copies === 2 ? 5 : copies === 3 ? 10 : copies === 4 ? 2 : 0;
    if (tile.category === 'wind') return matching;
    const has = (offset: number) => counts.has(`${tile.suit}-${tile.rank + offset}`);
    const left = has(-1),
      right = has(1),
      farLeft = has(-2),
      farRight = has(2);
    const sequence = (left && farLeft) || (left && right) || (right && farRight);
    return (
      matching +
      (sequence ? 4 : 0) +
      2 * (Number(left) + Number(right)) +
      Number(farLeft) +
      Number(farRight)
    );
  };
  let discard = hand[0]!;
  let lowestScore = score(discard);
  for (const tile of hand.slice(1)) {
    const tileScore = score(tile);
    if (tileScore < lowestScore) {
      discard = tile;
      lowestScore = tileScore;
    }
  }
  return discard;
}
