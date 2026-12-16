import { tileForFace } from '../hu.js';
import type { Meld } from '../meld.js';
import { getDiscardCandidates } from '../reducer.js';
import { FOUR_COPY_INDEXES } from '../state.js';
import type { DiHuDeclaration, FlowerTile, GameState, OrdinaryHandTile } from '../state.js';
import { countFaces } from './shanten.js';

export interface AiObservation {
  readonly hand: readonly OrdinaryHandTile[];
  readonly legalDiscards: readonly OrdinaryHandTile[];
  readonly melds: readonly Meld[];
  readonly allMelds: readonly Meld[];
  readonly flowers: readonly FlowerTile[];
  readonly playerIndex: number;
  readonly dealerIndex: number;
  readonly diHuDeclaration?: DiHuDeclaration;
  readonly knownCounts: readonly number[];
  readonly passHu?: boolean;
  readonly wallCount: number;
  readonly visibleFlowers: number;
  readonly opponentHandCount: number;
  readonly ownDiscardCount?: number;
}

export interface PengObservation extends AiObservation {
  readonly tile: OrdinaryHandTile;
  readonly source: number;
}

export function createAiObservation(
  game: GameState,
  playerIndex = game.currentPlayerIndex,
): AiObservation {
  const player = game.players[playerIndex]!;
  // evaluateHu takes Meld values. Represent opponents' public faces with local copy
  // numbers, so their actual entity IDs never enter the policy.
  const owned = new Set([...player.hand, ...player.melds.flatMap((m) => m.tiles)].map((t) => t.id));
  const allMelds = game.players.flatMap((other, index) => {
    if (index === playerIndex) return player.melds;
    return other.melds.map((meld, i): Meld => {
      const tiles = FOUR_COPY_INDEXES.map((copy) => tileForFace(meld.tiles[0]!, copy))
        .filter((tile) => !owned.has(tile.id))
        .slice(0, meld.tiles.length);
      if (tiles.length !== meld.tiles.length) throw new RangeError('Invalid public meld counts');
      return {
        id: 'public-' + index + '-' + i,
        type: meld.type,
        tiles,
        ...(meld.type === 'an-gang'
          ? {}
          : { fromPlayerIndex: meld.fromPlayerIndex, claimedTileId: tiles[0]!.id }),
      };
    });
  });
  const discards = game.players.flatMap((p) =>
    p.discardPile.filter((d) => d.claimedByMeldId === undefined).map((d) => d.tile),
  );
  const knownCounts = countFaces([
    ...player.hand,
    ...discards,
    ...allMelds.flatMap((m) => m.tiles),
  ]);
  return {
    hand: player.hand,
    legalDiscards: game.currentPlayerIndex === playerIndex ? getDiscardCandidates(game) : [],
    melds: player.melds,
    flowers: player.flowers,
    allMelds,
    playerIndex,
    ownDiscardCount: player.discardPile.length,
    dealerIndex: game.dealerIndex,
    diHuDeclaration: game.diHuDeclarations?.declarations.find((d) => d.playerIndex === playerIndex),
    knownCounts,
    passHu: player.passHu,
    wallCount: game.wall.length,
    visibleFlowers: game.players.reduce((n, p) => n + p.flowers.length, 0),
    opponentHandCount: game.players.reduce(
      (n, p, i) => n + (i === playerIndex ? 0 : p.hand.length),
      0,
    ),
  };
}
