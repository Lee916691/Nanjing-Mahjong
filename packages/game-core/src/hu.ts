import type { Meld } from './meld.js';
import {
  FOUR_COPY_INDEXES,
  NUMBER_TILE_RANKS,
  NUMBER_TILE_SUITS,
  WIND_TILE_KINDS,
} from './state.js';
import type { OrdinaryHandTile, OrdinaryTileFace, SelfDrawSource } from './state.js';
import type { HandResult, HuEvaluation, HuPattern, PendingHuScoringEvent } from './state.js';

export interface HuStructureInput {
  readonly concealedTiles: readonly OrdinaryHandTile[];
  readonly winningTile: OrdinaryHandTile;
  readonly melds: readonly Meld[];
}

export interface HuSequence {
  readonly type: 'sequence';
  readonly tiles: readonly [OrdinaryTileFace, OrdinaryTileFace, OrdinaryTileFace];
}

export interface HuTriplet {
  readonly type: 'triplet';
  readonly tileFace: OrdinaryTileFace;
}

export type HuConcealedMeld = HuSequence | HuTriplet;

export interface StandardHuStructure {
  readonly type: 'standard';
  readonly existingMeldCount: number;
  readonly pair: OrdinaryTileFace;
  readonly concealedMelds: readonly HuConcealedMeld[];
}

export interface SevenPairsHuStructure {
  readonly type: 'seven-pairs';
  readonly pairs: readonly OrdinaryTileFace[];
}

export interface DragonSevenPairsHuStructure {
  readonly type: 'dragon-seven-pairs';
  readonly pairs: readonly OrdinaryTileFace[];
  readonly dragon: OrdinaryTileFace;
}

export type ThreeMouthSpecialHuTrigger =
  'discard-peng-opportunity' | 'discard-ming-gang-opportunity' | 'self-draw-an-gang-opportunity';

export interface ThreeMouthForcedHuStructure {
  readonly type: 'three-mouth-forced';
  readonly trigger: ThreeMouthSpecialHuTrigger;
}

export type HuStructure =
  | StandardHuStructure
  | SevenPairsHuStructure
  | DragonSevenPairsHuStructure
  | ThreeMouthForcedHuStructure
  | { readonly type: 'three-pure-forced' };

const FACE_KEYS = [
  ...NUMBER_TILE_SUITS.flatMap((suit) => NUMBER_TILE_RANKS.map((rank) => `${suit}-${rank}`)),
  ...WIND_TILE_KINDS.map((wind) => `wind-${wind}`),
] as const;

export interface WinningTileFacesInput {
  readonly concealedTiles: readonly OrdinaryHandTile[];
  readonly melds: readonly Meld[];
}

export function getWinningTileFaces(
  input: WinningTileFacesInput,
): readonly OrdinaryTileFace[] | null {
  if (!isRecord(input) || !Array.isArray(input.concealedTiles) || !Array.isArray(input.melds)) {
    return null;
  }
  if (
    input.melds.length > 4 ||
    input.concealedTiles.length !== (4 - input.melds.length) * 3 + 1 ||
    !input.concealedTiles.every(isValidOrdinaryHandTile) ||
    !input.melds.every(isValidMeld) ||
    new Set(input.melds.map((meld) => meld.id)).size !== input.melds.length
  ) {
    return null;
  }
  const allTiles = [...input.concealedTiles, ...input.melds.flatMap((meld) => meld.tiles)];
  if (
    new Set(allTiles.map((tile) => tile.id)).size !== allTiles.length ||
    [...countFaces(allTiles).values()].some((count) => count > 4)
  ) {
    return null;
  }

  const usedIds = new Set(allTiles.map((tile) => tile.id));
  const counts = countFaces(allTiles);
  const result: OrdinaryTileFace[] = [];
  for (const key of FACE_KEYS) {
    if ((counts.get(key) ?? 0) >= 4) continue;
    const face = faceFromKey(key);
    const copy = FOUR_COPY_INDEXES.find(
      (candidate) => !usedIds.has(tileIdForFace(face, candidate)),
    );
    if (!copy) return null;
    const winningTile = tileForFace(face, copy);
    if (
      evaluateHuStructure({ concealedTiles: input.concealedTiles, winningTile, melds: input.melds })
    ) {
      result.push(face);
    }
  }
  return result;
}

export function evaluateHuStructure(input: HuStructureInput): HuStructure | null {
  return huStructures(input).next().value ?? null;
}

/** Wait queries stop at the first solution; scoring can inspect every legal decomposition. */
export function* huStructures(input: HuStructureInput): Generator<HuStructure, void> {
  if (!isValidInput(input)) return;

  const allConcealedTiles = [...input.concealedTiles, input.winningTile];
  const counts = countFaces(allConcealedTiles);

  if (input.melds.length === 0 && allConcealedTiles.length === 14) {
    const pairs = sevenPairs(counts);
    if (pairs) {
      const winningKey = faceKey(input.winningTile);
      if (
        (counts.get(winningKey) ?? 0) === 4 &&
        countFace(input.concealedTiles, winningKey) === 3
      ) {
        yield { type: 'dragon-seven-pairs', pairs, dragon: faceFromKey(winningKey) };
      } else yield { type: 'seven-pairs', pairs };
    }
  }

  const requiredConcealedMelds = 4 - input.melds.length;
  if (requiredConcealedMelds < 0 || allConcealedTiles.length !== requiredConcealedMelds * 3 + 2) {
    return;
  }

  for (const pairKey of FACE_KEYS) {
    if ((counts.get(pairKey) ?? 0) < 2) continue;
    const remaining = new Map(counts);
    remaining.set(pairKey, (remaining.get(pairKey) ?? 0) - 2);
    for (const concealedMelds of decomposeMelds(remaining)) {
      yield {
        type: 'standard',
        existingMeldCount: input.melds.length,
        pair: faceFromKey(pairKey),
        concealedMelds,
      };
    }
  }
}

function isValidInput(input: HuStructureInput): boolean {
  if (
    !isRecord(input) ||
    !Array.isArray(input.concealedTiles) ||
    !Array.isArray(input.melds) ||
    !input.concealedTiles.every(isValidOrdinaryHandTile) ||
    !isValidOrdinaryHandTile(input.winningTile) ||
    input.melds.length > 4 ||
    !input.melds.every(isValidMeld)
  ) {
    return false;
  }

  const allTiles = [
    ...input.concealedTiles,
    input.winningTile,
    ...input.melds.flatMap((meld) => meld.tiles),
  ];
  if (new Set(input.melds.map((meld) => meld.id)).size !== input.melds.length) return false;
  if (new Set(allTiles.map((tile) => tile.id)).size !== allTiles.length) return false;
  return [...countFaces(allTiles).values()].every((count) => count <= 4);
}

export function isValidMeld(meld: Meld): boolean {
  if (
    !meld ||
    typeof meld.id !== 'string' ||
    meld.id.trim().length === 0 ||
    !Array.isArray(meld.tiles) ||
    !meld.tiles.every(isValidOrdinaryHandTile)
  ) {
    return false;
  }
  if (
    meld.type !== 'peng' &&
    meld.type !== 'ming-gang' &&
    meld.type !== 'an-gang' &&
    meld.type !== 'bu-gang'
  ) {
    return false;
  }
  const requiredTileCount = meld.type === 'peng' ? 3 : 4;
  if (meld.tiles.length !== requiredTileCount) return false;
  if (new Set(meld.tiles.map((tile) => tile.id)).size !== meld.tiles.length) return false;
  const first = meld.tiles[0];
  if (!first || !meld.tiles.every((tile) => faceKey(tile) === faceKey(first))) return false;

  if (meld.type === 'an-gang') {
    return meld.claimedTileId === undefined && meld.fromPlayerIndex === undefined;
  }
  const claimedTiles = meld.type === 'bu-gang' ? meld.tiles.slice(0, 3) : meld.tiles;
  return (
    typeof meld.claimedTileId === 'string' &&
    claimedTiles.some((tile) => tile.id === meld.claimedTileId) &&
    Number.isInteger(meld.fromPlayerIndex) &&
    (meld.fromPlayerIndex ?? -1) >= 0 &&
    (meld.fromPlayerIndex ?? 4) < 4
  );
}

export function isValidOrdinaryHandTile(tile: unknown): tile is OrdinaryHandTile {
  if (!isRecord(tile) || !FOUR_COPY_INDEXES.some((copy) => copy === tile.copy)) return false;
  if (tile.category === 'number') {
    return (
      hasExactKeys(tile, ['category', 'id', 'suit', 'rank', 'copy']) &&
      NUMBER_TILE_SUITS.some((suit) => suit === tile.suit) &&
      NUMBER_TILE_RANKS.some((rank) => rank === tile.rank) &&
      tile.id === `${tile.suit}-${tile.rank}-${tile.copy}`
    );
  }
  return (
    tile.category === 'wind' &&
    hasExactKeys(tile, ['category', 'id', 'wind', 'copy']) &&
    WIND_TILE_KINDS.some((wind) => wind === tile.wind) &&
    tile.id === `wind-${tile.wind}-${tile.copy}`
  );
}

export const HU_PATTERNS: readonly HuPattern[] = [
  'men-qing',
  'all-pungs',
  'global-single-wait',
  'mixed-one-suit',
  'pure-one-suit',
  'seven-pairs',
  'dragon-seven-pairs',
  'no-flower',
  'pressure-absolute',
  'di-hu',
  'tian-hu',
  'hua-kai',
  'gang-kai',
];

export function isValidHuStructure(value: unknown): value is HuStructure {
  if (!isRecord(value)) return false;
  if (value.type === 'three-pure-forced') return hasExactKeys(value, ['type']);
  if (value.type === 'three-mouth-forced') {
    return (
      hasExactKeys(value, ['type', 'trigger']) &&
      (value.trigger === 'discard-peng-opportunity' ||
        value.trigger === 'discard-ming-gang-opportunity' ||
        value.trigger === 'self-draw-an-gang-opportunity')
    );
  }
  if (value.type === 'standard') {
    if (
      value.pairs !== undefined ||
      value.dragon !== undefined ||
      !isValidOrdinaryTileFace(value.pair) ||
      !isNonNegativeInteger(value.existingMeldCount) ||
      value.existingMeldCount > 4 ||
      !Array.isArray(value.concealedMelds) ||
      value.existingMeldCount + value.concealedMelds.length !== 4
    ) {
      return false;
    }
    const faces: OrdinaryTileFace[] = [value.pair, value.pair];
    for (const meld of value.concealedMelds) {
      if (!isRecord(meld)) return false;
      if (meld.type === 'triplet') {
        if (!isValidOrdinaryTileFace(meld.tileFace)) return false;
        faces.push(meld.tileFace, meld.tileFace, meld.tileFace);
      } else if (meld.type === 'sequence') {
        if (!Array.isArray(meld.tiles) || meld.tiles.length !== 3) return false;
        const sequence = meld.tiles;
        if (!sequence.every(isValidOrdinaryTileFace)) return false;
        const [first, second, third] = sequence;
        if (
          first?.category !== 'number' ||
          second?.category !== 'number' ||
          third?.category !== 'number' ||
          first.suit !== second.suit ||
          first.suit !== third.suit ||
          second.rank !== first.rank + 1 ||
          third.rank !== first.rank + 2
        ) {
          return false;
        }
        faces.push(first, second, third);
      } else {
        return false;
      }
    }
    return hasAtMostFourOfEachFace(faces);
  }
  if (value.type === 'seven-pairs' || value.type === 'dragon-seven-pairs') {
    if (
      value.pair !== undefined ||
      value.concealedMelds !== undefined ||
      value.existingMeldCount !== undefined ||
      !Array.isArray(value.pairs) ||
      value.pairs.length !== 7 ||
      !value.pairs.every(isValidOrdinaryTileFace) ||
      !hasAtMostFourOfEachFace(value.pairs.flatMap((face) => [face, face]))
    ) {
      return false;
    }
    if (value.type === 'seven-pairs') return value.dragon === undefined;
    const dragon = value.dragon;
    return (
      isValidOrdinaryTileFace(dragon) &&
      value.pairs.filter((face) => ordinaryTileFaceKey(face) === ordinaryTileFaceKey(dragon))
        .length === 2
    );
  }
  return false;
}

export function isValidHuEvaluation(value: unknown): value is HuEvaluation {
  if (!(
    isRecord(value) &&
    isValidHuStructure(value.structure) &&
    isValidHuPatterns(value.patterns) &&
    isNonNegativeInteger(value.hardFlowerCount) &&
    isNonNegativeInteger(value.softFlowerCount) &&
    value.amount === undefined &&
    value.multiplier === undefined &&
    value.isBiXiaHu === undefined
  ))
    return false;
  if (value.structure.type === 'three-pure-forced') {
    return (
      value.patterns.includes('global-single-wait') &&
      value.patterns.includes('pure-one-suit') &&
      value.patterns.every((pattern) =>
        ['men-qing', 'global-single-wait', 'pure-one-suit', 'no-flower', 'di-hu'].includes(pattern),
      )
    );
  }
  if (value.structure.type === 'three-mouth-forced') {
    const forcedPattern = value.patterns.includes('global-single-wait')
      ? 'global-single-wait'
      : value.patterns.includes('all-pungs')
        ? 'all-pungs'
        : null;
    if (
      !forcedPattern ||
      (forcedPattern === 'global-single-wait' && value.patterns.includes('all-pungs'))
    ) {
      return false;
    }
    const allowed = new Set<HuPattern>([
      'men-qing',
      forcedPattern,
      'mixed-one-suit',
      'pure-one-suit',
      'no-flower',
      'di-hu',
      'hua-kai',
      'gang-kai',
    ]);
    if (value.patterns.some((pattern) => !allowed.has(pattern))) return false;
  }
  return (
    !value.patterns.includes('tian-hu') ||
    (value.patterns.length === 1 && value.hardFlowerCount === 0 && value.softFlowerCount === 0)
  );
}

export function isValidHandResult(value: unknown, playerCount: number): value is HandResult {
  if (!isRecord(value) || !Number.isInteger(playerCount) || playerCount <= 0) return false;
  if (value.type === 'package') {
    return (
      (value.kind === 'three-mouth' || value.kind === 'three-pure') &&
      isPlayerIndex(value.winnerPlayerIndex, playerCount) &&
      isPlayerIndex(value.payerPlayerIndex, playerCount) &&
      value.winnerPlayerIndex !== value.payerPlayerIndex &&
      isRecord(value.evaluation) &&
      isValidHuPatterns(value.evaluation.patterns) &&
      (value.evaluation.patterns.includes('global-single-wait') ||
        value.evaluation.patterns.includes('all-pungs')) &&
      isNonNegativeInteger(value.evaluation.hardFlowerCount) &&
      isNonNegativeInteger(value.evaluation.softFlowerCount) &&
      hasValidModeFlowers(value.evaluation, playerCount, true) &&
      value.evaluation.structure === undefined
    );
  }
  if (value.type === 'draw') {
    return (
      value.reason === 'wall-exhausted' &&
      value.source === undefined &&
      value.winningTile === undefined &&
      value.payerPlayerIndex === undefined &&
      value.winners === undefined &&
      value.winner === undefined &&
      value.drawSource === undefined &&
      value.formedFlowerKongDuringReplacement === undefined &&
      value.transfers === undefined
    );
  }
  if (
    value.type !== 'win' ||
    value.reason !== undefined ||
    !isValidOrdinaryHandTile(value.winningTile) ||
    value.transfers !== undefined ||
    value.selfDrawProvenance !== undefined ||
    value.amount !== undefined ||
    value.multiplier !== undefined ||
    value.isBiXiaHu !== undefined
  ) {
    return false;
  }
  if (value.source === 'self-draw') {
    const forced =
      value.winner && isRecord(value.winner)
        ? isRecord(value.winner.evaluation) &&
          isRecord(value.winner.evaluation.structure) &&
          value.winner.evaluation.structure.type === 'three-mouth-forced'
        : false;
    return (
      (forced
        ? isPlayerIndex(value.payerPlayerIndex, playerCount)
        : value.payerPlayerIndex === undefined) &&
      value.winners === undefined &&
      value.selfDrawProvenance === undefined &&
      isRecord(value.winner) &&
      isPlayerIndex(value.winner.playerIndex, playerCount) &&
      isValidHuEvaluation(value.winner.evaluation) &&
      hasValidPackageKind(value.winner.packageKind) &&
      hasValidModeFlowers(value.winner.evaluation, playerCount, true) &&
      hasValidForcedHuMetadata(
        value.winner,
        value.winner.evaluation,
        playerCount,
        'self-draw',
        value.payerPlayerIndex,
      ) &&
      value.winner.transfers === undefined &&
      isValidSelfDrawSourceSummary(value)
    );
  }
  if (
    (value.source !== 'discard' && value.source !== 'rob-bu-gang') ||
    value.winner !== undefined ||
    value.drawSource !== undefined ||
    value.formedFlowerKongDuringReplacement !== undefined ||
    !isPlayerIndex(value.payerPlayerIndex, playerCount) ||
    !Array.isArray(value.winners) ||
    value.winners.length === 0
  )
    return false;
  const payerPlayerIndex = value.payerPlayerIndex;
  const hasForcedWinner = value.winners.some(
    (winner) =>
      isRecord(winner) &&
      isRecord(winner.evaluation) &&
      isRecord(winner.evaluation.structure) &&
      winner.evaluation.structure.type === 'three-mouth-forced',
  );
  if (hasForcedWinner !== isPlayerIndex(value.triggerPlayerIndex, playerCount)) return false;
  const orderingOriginPlayerIndex =
    hasForcedWinner && typeof value.triggerPlayerIndex === 'number'
      ? value.triggerPlayerIndex
      : payerPlayerIndex;
  const indexes: number[] = [];
  for (const winner of value.winners) {
    const winnerPayerPlayerIndex = isRecord(winner)
      ? (winner.payerPlayerIndex ?? payerPlayerIndex)
      : payerPlayerIndex;
    if (
      !isRecord(winner) ||
      !isPlayerIndex(winner.playerIndex, playerCount) ||
      !isPlayerIndex(winnerPayerPlayerIndex, playerCount) ||
      winner.playerIndex === winnerPayerPlayerIndex ||
      (!hasForcedWinner && winner.payerPlayerIndex !== undefined) ||
      (hasForcedWinner && winner.payerPlayerIndex === undefined) ||
      !isValidHuEvaluation(winner.evaluation) ||
      !hasValidPackageKind(winner.packageKind) ||
      (value.source === 'rob-bu-gang' && winner.packageKind !== undefined) ||
      !hasValidModeFlowers(
        winner.evaluation,
        playerCount,
        winner.packageKind !== undefined || winner.threeMouthResolution !== undefined,
      ) ||
      (isRecord(winner.threeMouthResolution) &&
        winner.threeMouthResolution.triggerPlayerIndex !== orderingOriginPlayerIndex) ||
      !hasValidForcedHuMetadata(
        winner,
        winner.evaluation,
        playerCount,
        value.source,
        winnerPayerPlayerIndex,
      ) ||
      winner.transfers !== undefined
    ) {
      return false;
    }
    indexes.push(winner.playerIndex);
  }
  if (new Set(indexes).size !== indexes.length) return false;
  return indexes.every(
    (index, position) =>
      position === 0 ||
      clockwiseDistance(orderingOriginPlayerIndex, indexes[position - 1]!, playerCount) <
        clockwiseDistance(orderingOriginPlayerIndex, index, playerCount),
  );
}

export function isValidPendingHuScoringEvent(
  value: unknown,
  playerCount: number,
): value is PendingHuScoringEvent {
  if (
    !isRecord(value) ||
    value.type !== 'hu-resolved' ||
    value.status !== 'pending' ||
    !isPlayerIndex(value.winnerPlayerIndex, playerCount) ||
    !isValidOrdinaryHandTile(value.winningTile) ||
    !isValidHuEvaluation(value.evaluation) ||
    !hasValidPackageKind(value.packageKind) ||
    (value.source === 'rob-bu-gang' && value.packageKind !== undefined) ||
    !hasValidModeFlowers(
      value.evaluation,
      playerCount,
      value.source === 'self-draw' ||
        value.packageKind !== undefined ||
        value.threeMouthResolution !== undefined,
    )
  )
    return false;
  if (value.source === 'self-draw') {
    const forced = value.evaluation.structure.type === 'three-mouth-forced';
    return (
      (forced
        ? isPlayerIndex(value.payerPlayerIndex, playerCount)
        : value.payerPlayerIndex === undefined) &&
      value.winner === undefined &&
      value.winners === undefined &&
      value.amount === undefined &&
      value.multiplier === undefined &&
      hasValidForcedHuMetadata(
        value,
        value.evaluation,
        playerCount,
        'self-draw',
        value.payerPlayerIndex,
      ) &&
      isValidSelfDrawSourceSummary(value)
    );
  }
  return (
    (value.source === 'discard' || value.source === 'rob-bu-gang') &&
    value.drawSource === undefined &&
    value.formedFlowerKongDuringReplacement === undefined &&
    value.winner === undefined &&
    value.winners === undefined &&
    isPlayerIndex(value.payerPlayerIndex, playerCount) &&
    value.winnerPlayerIndex !== value.payerPlayerIndex &&
    hasValidForcedHuMetadata(
      value,
      value.evaluation,
      playerCount,
      value.source,
      value.payerPlayerIndex,
    )
  );
}

function hasValidPackageKind(value: unknown): boolean {
  return (
    value === undefined || value === 'three-mouth' || value === 'three-pure' || value === 'global'
  );
}

function hasValidModeFlowers(
  value: unknown,
  playerCount: number,
  selfDrawSettlement: boolean,
): boolean {
  if (!isRecord(value)) return false;
  const items = value.softFlowerItems;
  if (playerCount !== 2)
    return (
      !Array.isArray(items) || !items.some((item) => isRecord(item) && item.kind === 'self-draw')
    );
  const expected =
    selfDrawSettlement && Array.isArray(value.patterns) && !value.patterns.includes('tian-hu');
  if (items === undefined) return !expected && value.softFlowerCount === 0;
  if (!Array.isArray(items)) return false;
  const kinds = [
    'missing-suit',
    'exposed-kong',
    'concealed-kong',
    'wind-triplet',
    'closed-wait',
    'edge-wait',
    'single-wait',
    'self-draw',
  ];
  if (
    !items.every(
      (item) =>
        isRecord(item) &&
        kinds.includes(String(item.kind)) &&
        isNonNegativeInteger(item.count) &&
        item.count > 0,
    )
  )
    return false;
  if (
    new Set(items.map((item) => item.kind)).size !== items.length ||
    items.reduce((sum, item) => sum + item.count, 0) !== value.softFlowerCount
  )
    return false;
  const bonus = items.filter((item) => item.kind === 'self-draw');
  return expected ? bonus.length === 1 && bonus[0].count === 2 : bonus.length === 0;
}

function hasValidForcedHuMetadata(
  value: Record<string, unknown>,
  evaluation: HuEvaluation,
  playerCount: number,
  source: 'discard' | 'rob-bu-gang' | 'self-draw',
  topLevelPayerPlayerIndex: unknown,
): boolean {
  const metadata = value.threeMouthResolution;
  if (evaluation.structure.type === 'three-pure-forced')
    return source === 'discard' && value.packageKind === 'three-pure' && metadata === undefined;
  if (evaluation.structure.type !== 'three-mouth-forced') return metadata === undefined;
  if (!isRecord(metadata) || source === 'rob-bu-gang') return false;
  const expectedTrigger = evaluation.structure.trigger;
  const forcedBasePattern = evaluation.patterns.includes('global-single-wait')
    ? 'global-single-wait'
    : evaluation.patterns.includes('all-pungs')
      ? 'all-pungs'
      : null;
  const winnerPlayerIndex =
    typeof value.playerIndex === 'number'
      ? value.playerIndex
      : typeof value.winnerPlayerIndex === 'number'
        ? value.winnerPlayerIndex
        : null;
  return (
    hasExactKeys(metadata, [
      'triggerSource',
      'triggerPlayerIndex',
      'settlementMode',
      'forcedBasePattern',
      'payerPlayerIndex',
    ]) &&
    metadata.triggerSource === expectedTrigger &&
    isPlayerIndex(metadata.triggerPlayerIndex, playerCount) &&
    metadata.settlementMode === 'self-draw' &&
    metadata.forcedBasePattern === forcedBasePattern &&
    isPlayerIndex(metadata.payerPlayerIndex, playerCount) &&
    metadata.payerPlayerIndex === topLevelPayerPlayerIndex &&
    metadata.payerPlayerIndex !== winnerPlayerIndex &&
    (source === 'self-draw'
      ? expectedTrigger === 'self-draw-an-gang-opportunity' &&
        metadata.triggerPlayerIndex === winnerPlayerIndex &&
        forcedBasePattern === 'global-single-wait'
      : (expectedTrigger === 'discard-peng-opportunity' ||
          expectedTrigger === 'discard-ming-gang-opportunity') &&
        metadata.triggerPlayerIndex !== winnerPlayerIndex &&
        (forcedBasePattern === 'global-single-wait') ===
          (metadata.triggerPlayerIndex === metadata.payerPlayerIndex))
  );
}

const SELF_DRAW_SOURCES: readonly SelfDrawSource[] = [
  'initial-dealer',
  'wall-head',
  'flower-replacement',
  'ming-gang-tail',
  'an-gang-tail',
  'bu-gang-tail',
];

function isValidSelfDrawSourceSummary(value: Record<string, unknown>): boolean {
  if (!SELF_DRAW_SOURCES.some((source) => source === value.drawSource)) return false;
  return value.drawSource === 'flower-replacement'
    ? typeof value.formedFlowerKongDuringReplacement === 'boolean'
    : value.formedFlowerKongDuringReplacement === undefined;
}

function isValidHuPatterns(value: unknown): value is readonly HuPattern[] {
  if (!Array.isArray(value)) return false;
  let previous = -1;
  for (const pattern of value) {
    const index = HU_PATTERNS.findIndex((candidate) => candidate === pattern);
    if (index < 0 || index <= previous) return false;
    previous = index;
  }
  return (
    !(value.includes('hua-kai') && value.includes('gang-kai')) &&
    !(value.includes('tian-hu') && value.includes('di-hu')) &&
    (!value.includes('tian-hu') || value.length === 1)
  );
}

export function isValidOrdinaryTileFace(value: unknown): value is OrdinaryTileFace {
  if (!isRecord(value)) return false;
  return value.category === 'number'
    ? hasExactKeys(value, ['category', 'suit', 'rank']) &&
        NUMBER_TILE_SUITS.some((suit) => suit === value.suit) &&
        NUMBER_TILE_RANKS.some((rank) => rank === value.rank)
    : value.category === 'wind' &&
        hasExactKeys(value, ['category', 'wind']) &&
        WIND_TILE_KINDS.some((wind) => wind === value.wind);
}

function hasAtMostFourOfEachFace(faces: readonly OrdinaryTileFace[]): boolean {
  const counts = new Map<string, number>();
  for (const face of faces) {
    const key = ordinaryTileFaceKey(face);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts.values()].every((count) => count <= 4);
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
  );
}

function isPlayerIndex(value: unknown, playerCount: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < playerCount;
}

function clockwiseDistance(from: number, to: number, playerCount: number): number {
  return (to - from + playerCount) % playerCount;
}

function sevenPairs(counts: ReadonlyMap<string, number>): OrdinaryTileFace[] | null {
  if ([...counts.values()].some((count) => count !== 2 && count !== 4)) return null;
  const pairs = FACE_KEYS.flatMap((key) =>
    Array.from({ length: (counts.get(key) ?? 0) / 2 }, () => faceFromKey(key)),
  );
  return pairs.length === 7 ? pairs : null;
}

function* decomposeMelds(
  counts: ReadonlyMap<string, number>,
  sequenceFirst?: string,
): Generator<HuConcealedMeld[]> {
  const key = FACE_KEYS.find((k) => (counts.get(k) ?? 0) > 0);
  if (!key) {
    yield [];
    return;
  }
  const face = faceFromKey(key);
  // When a triplet and sequence share a first tile, visit the triplet-first order only.
  if (key !== sequenceFirst && counts.get(key)! >= 3) {
    const remaining = new Map(counts);
    remaining.set(key, counts.get(key)! - 3);
    for (const rest of decomposeMelds(remaining))
      yield [{ type: 'triplet', tileFace: face }, ...rest];
  }
  if (face.category !== 'number' || face.rank > 7) return;
  const second = `${face.suit}-${face.rank + 1}`,
    third = `${face.suit}-${face.rank + 2}`;
  if (!counts.get(second) || !counts.get(third)) return;
  const remaining = new Map(counts);
  for (const k of [key, second, third]) remaining.set(k, counts.get(k)! - 1);
  for (const rest of decomposeMelds(remaining, key))
    yield [{ type: 'sequence', tiles: [face, faceFromKey(second), faceFromKey(third)] }, ...rest];
}

function countFaces(tiles: readonly OrdinaryHandTile[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const tile of tiles) counts.set(faceKey(tile), (counts.get(faceKey(tile)) ?? 0) + 1);
  return counts;
}

function countFace(tiles: readonly OrdinaryHandTile[], key: string): number {
  return tiles.filter((tile) => faceKey(tile) === key).length;
}

export function ordinaryTileFace(tile: OrdinaryHandTile): OrdinaryTileFace {
  return tile.category === 'number'
    ? { category: 'number', suit: tile.suit, rank: tile.rank }
    : { category: 'wind', wind: tile.wind };
}

export function ordinaryTileFaceKey(tileFace: OrdinaryTileFace): string {
  return tileFace.category === 'number'
    ? `${tileFace.suit}-${tileFace.rank}`
    : `wind-${tileFace.wind}`;
}

function faceKey(tile: OrdinaryHandTile): string {
  return ordinaryTileFaceKey(ordinaryTileFace(tile));
}

function tileIdForFace(
  face: OrdinaryTileFace,
  copy: (typeof FOUR_COPY_INDEXES)[number],
): OrdinaryHandTile['id'] {
  return face.category === 'number'
    ? `${face.suit}-${face.rank}-${copy}`
    : `wind-${face.wind}-${copy}`;
}

export function tileForFace(
  face: OrdinaryTileFace,
  copy: (typeof FOUR_COPY_INDEXES)[number],
): OrdinaryHandTile {
  return face.category === 'number'
    ? {
        category: 'number',
        id: `${face.suit}-${face.rank}-${copy}`,
        suit: face.suit,
        rank: face.rank,
        copy,
      }
    : { category: 'wind', id: `wind-${face.wind}-${copy}`, wind: face.wind, copy };
}

function faceFromKey(key: string): OrdinaryTileFace {
  if (key.startsWith('wind-')) {
    const wind = WIND_TILE_KINDS.find((candidate) => `wind-${candidate}` === key);
    if (!wind) throw new Error(`Invalid wind face key ${key}`);
    return { category: 'wind', wind };
  }
  const [suitValue, rankValue] = key.split('-');
  const suit = NUMBER_TILE_SUITS.find((candidate) => candidate === suitValue);
  const rank = NUMBER_TILE_RANKS.find((candidate) => candidate === Number(rankValue));
  if (!suit || !rank) throw new Error(`Invalid number face key ${key}`);
  return { category: 'number', suit, rank };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}
