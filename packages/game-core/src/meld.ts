import type { OrdinaryHandTile, TileId } from './state.js';

export type MeldType = 'peng' | 'ming-gang' | 'an-gang' | 'bu-gang';

export interface Meld {
  readonly id: string;
  readonly type: MeldType;
  readonly tiles: readonly OrdinaryHandTile[];
  readonly claimedTileId?: TileId;
  readonly fromPlayerIndex?: number;
}

export const category = (tile: OrdinaryHandTile): string =>
  tile.category === 'wind' ? 'wind' : tile.suit;
export function threePure(melds: readonly Meld[]): string | null {
  if (melds.length < 3 || !melds[0]?.tiles[0]) return null;
  const group = category(melds[0].tiles[0]);
  return melds.every((m) => m.tiles.every((t) => category(t) === group)) ? group : null;
}
