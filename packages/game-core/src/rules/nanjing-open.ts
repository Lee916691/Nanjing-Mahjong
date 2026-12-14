import type { PackageEvaluation, ScoreTransfer, SoftFlowerItem, SoftFlowerKind } from '../state.js';
import type { ReactionResponseType } from '../actions.js';
import {
  huStructures,
  getWinningTileFaces,
  isValidMeld,
  isValidOrdinaryHandTile,
  isValidOrdinaryTileFace,
  ordinaryTileFace,
  ordinaryTileFaceKey,
} from '../hu.js';
import { category, threePure } from '../meld.js';
import type { HuStructure } from '../hu.js';
import {
  NUMBER_TILE_RANKS,
  NUMBER_TILE_SUITS,
  FOUR_COPY_FLOWER_KINDS,
  FOUR_COPY_INDEXES,
  PLANT_FLOWER_KINDS,
  SEASON_FLOWER_KINDS,
  WIND_TILE_KINDS,
  isSameOrdinaryTileFace,
} from '../state.js';
import type {
  HuEvaluation,
  HuPattern,
  OrdinaryHandTile,
  OrdinaryTileFace,
  ReactionAvailability,
} from '../state.js';
import type {
  DiscardReactionAvailabilityContext,
  HuEvaluationContext,
  ReactionAvailabilityContext,
  RuleSet,
  SpecialDiscardScoringContext,
  ThreeMouthForcedHuContext,
  ThreeMouthForcedHuResolution,
} from './RuleSet.js';

export const PATTERN_POINTS: Readonly<Record<HuPattern, number>> = {
  'men-qing': 10,
  'all-pungs': 30,
  'global-single-wait': 80,
  'mixed-one-suit': 30,
  'pure-one-suit': 40,
  'seven-pairs': 40,
  'dragon-seven-pairs': 100,
  'no-flower': 30,
  'pressure-absolute': 30,
  'di-hu': 30,
  'tian-hu': 0,
  'hua-kai': 10,
  'gang-kai': 20,
};

function patternPoints(patterns: readonly HuPattern[]): number {
  return patterns.reduce((sum, p) => sum + PATTERN_POINTS[p], 0);
}

export function huPayment(evaluation: PackageEvaluation, shares = 1): number {
  const flowers = evaluation.hardFlowerCount + evaluation.softFlowerCount;
  return roundHuPayment((10 + patternPoints(evaluation.patterns) + 2 * flowers) * 2, shares);
}

/** Rule 12.7: one payment per payer and winner, even when one payer owes three shares. */
export function roundHuPayment(share: number, shares = 1): number {
  return Math.ceil((share * shares) / 5) * 5;
}

export function forcedPackageTransfers(
  evaluation: PackageEvaluation,
  winner: number,
  payer: number,
  playerCount = 4,
): ScoreTransfer[] {
  return [
    {
      fromPlayerIndex: payer,
      toPlayerIndex: winner,
      amount: huPayment(evaluation, playerCount - 1),
    },
  ];
}

export const NANJING_OPEN_RULE_SET: RuleSet = {
  id: 'nanjing-open',
  playerCount: 4,
  displayName: '\u5357\u4eac\u9ebb\u5c06\u657e\u5f00\u5934',
  totalEffectiveDealerTurns: 16,
  validateAction: () => true,
  applyAction: (state) => state,
  getAvailableReactions: getNanjingOpenAvailableReactions,
  getMingGangScoreTransfers: ({ receiverPlayerIndex, payerPlayerIndex }) => [
    { fromPlayerIndex: payerPlayerIndex, toPlayerIndex: receiverPlayerIndex, amount: 20 },
  ],
  getAnGangScoreTransfers: ({ playerIndex, playerCount }) =>
    otherPlayers(playerIndex, playerCount).map((payerPlayerIndex) => ({
      fromPlayerIndex: payerPlayerIndex,
      toPlayerIndex: playerIndex,
      amount: 10,
    })),
  getBuGangScoreTransfers: ({ playerIndex, payerPlayerIndex }) => [
    { fromPlayerIndex: payerPlayerIndex, toPlayerIndex: playerIndex, amount: 20 },
  ],
  getSpecialDiscardScoreTransfers: getSpecialDiscardScoreTransfers,
  evaluateHu: evaluateNanjingOpenHu,
  getHuScoreTransfers: (context) => {
    const { source, winnerPlayerIndex, evaluation } = context;
    if (source === 'self-draw') {
      if (
        context.packagePayerPlayerIndex !== undefined &&
        context.drawSource !== 'initial-dealer'
      ) {
        return forcedPackageTransfers(
          evaluation,
          winnerPlayerIndex,
          context.packagePayerPlayerIndex,
          context.playerCount,
        );
      }
      const amount = context.drawSource === 'initial-dealer' ? 1000 : huPayment(evaluation);
      return otherPlayers(winnerPlayerIndex, context.playerCount).map((payerPlayerIndex) => ({
        fromPlayerIndex: payerPlayerIndex,
        toPlayerIndex: winnerPlayerIndex,
        amount,
      }));
    }
    return [
      {
        fromPlayerIndex: context.payerPlayerIndex,
        toPlayerIndex: winnerPlayerIndex,
        amount: huPayment(evaluation, source === 'rob-bu-gang' ? 3 : 1),
      },
    ];
  },
  getThreeMouthForcedHuResolution: getThreeMouthForcedHuResolution,
  getFlowerKongScoreTransfers: ({ playerIndex, playerCount }) =>
    otherPlayers(playerIndex, playerCount).map((payerPlayerIndex) => ({
      fromPlayerIndex: payerPlayerIndex,
      toPlayerIndex: playerIndex,
      amount: 20,
    })),
};

export function withSelfDrawFlowers<T extends PackageEvaluation>(evaluation: T): T {
  if (
    evaluation.patterns.includes('tian-hu') ||
    evaluation.softFlowerItems?.some((item) => item.kind === 'self-draw')
  )
    return evaluation;
  return {
    ...evaluation,
    softFlowerCount: evaluation.softFlowerCount + 2,
    softFlowerItems: [...(evaluation.softFlowerItems ?? []), { kind: 'self-draw', count: 2 }],
  };
}

export const NANJING_OPEN_DUO_RULE_SET: RuleSet = {
  ...NANJING_OPEN_RULE_SET,
  id: 'nanjing-open-duo',
  displayName: '南京麻将双人敞开头',
  playerCount: 2,
  totalEffectiveDealerTurns: 8,
  evaluateHu: (context) => {
    if (
      context.playerCount !== 2 ||
      !isPlayerIndex(context.winnerPlayerIndex, 2) ||
      (context.source !== 'self-draw' && !isPlayerIndex(context.payerPlayerIndex, 2))
    )
      return null;
    const evaluation = evaluateNanjingOpenHu(context);
    return evaluation && context.source === 'self-draw'
      ? withSelfDrawFlowers(evaluation)
      : evaluation;
  },
  getAnGangScoreTransfers: (context) =>
    NANJING_OPEN_RULE_SET.getAnGangScoreTransfers(context).map((transfer) => ({
      ...transfer,
      amount: 20,
    })),
  getHuScoreTransfers: (context) =>
    NANJING_OPEN_RULE_SET.getHuScoreTransfers(
      context.source === 'rob-bu-gang' ? { ...context, source: 'discard' } : context,
    ),
  getThreeMouthForcedHuResolution: (context) => getThreeMouthForcedHuResolution(context, 2),
  getSpecialDiscardScoreTransfers: (context) => getSpecialDiscardScoreTransfers(context, 2),
};

function getThreeMouthForcedHuResolution(
  context: ThreeMouthForcedHuContext,
  playerCount = 4,
): ThreeMouthForcedHuResolution | null {
  if (!isValidThreeMouthForcedHuContext(context, playerCount)) return null;
  const allTiles = [
    ...context.concealedTiles,
    context.winningTile,
    ...context.melds.flatMap((meld) => meld.tiles),
  ];
  const numberSuits = new Set(
    allTiles.filter((tile) => tile.category === 'number').map((tile) => tile.suit),
  );
  const hasWinds = allTiles.some((tile) => tile.category === 'wind');
  const patterns: HuPattern[] = [];
  if (context.melds.every((meld) => meld.type !== 'peng')) patterns.push('men-qing');
  patterns.push(context.forcedBasePattern);
  if (numberSuits.size === 1 && hasWinds) patterns.push('mixed-one-suit');
  if (numberSuits.size === 1 && !hasWinds) patterns.push('pure-one-suit');
  if (context.flowers.length === 0) patterns.push('no-flower');
  if (isApplicableThreeMouthDiHu(context)) patterns.push('di-hu');
  if (context.source === 'self-draw') {
    if (
      context.drawSource === 'ming-gang-tail' ||
      context.drawSource === 'an-gang-tail' ||
      context.drawSource === 'bu-gang-tail' ||
      (context.drawSource === 'flower-replacement' && context.formedFlowerKongDuringReplacement)
    ) {
      patterns.push('gang-kai');
    } else if (context.drawSource === 'flower-replacement') {
      patterns.push('hua-kai');
    }
  }
  const structure: HuStructure = { type: 'three-mouth-forced', trigger: context.trigger };
  const softFlowerItems = softFlowerBreakdown(context, structure, patterns, false);
  const baseEvaluation: HuEvaluation = {
    structure,
    patterns,
    hardFlowerCount: context.flowers.length,
    softFlowerCount: softFlowerItems.reduce((total, item) => total + item.count, 0),
    softFlowerItems,
  };
  const evaluation = playerCount === 2 ? withSelfDrawFlowers(baseEvaluation) : baseEvaluation;
  const threeMouthResolution = {
    triggerSource: context.trigger,
    triggerPlayerIndex:
      context.source === 'discard' ? context.discarderPlayerIndex : context.winnerPlayerIndex,
    settlementMode: 'self-draw' as const,
    forcedBasePattern: context.forcedBasePattern,
    payerPlayerIndex: context.payerPlayerIndex,
  };
  return {
    evaluation,
    transfers: forcedPackageTransfers(
      evaluation,
      context.winnerPlayerIndex,
      context.payerPlayerIndex,
      context.playerCount,
    ),
    threeMouthResolution,
  };
}

function isValidThreeMouthForcedHuContext(
  value: unknown,
  playerCount = 4,
): value is ThreeMouthForcedHuContext {
  if (
    !isRecord(value) ||
    value.playerCount !== playerCount ||
    !isPlayerIndex(value.winnerPlayerIndex, playerCount) ||
    !isPlayerIndex(value.payerPlayerIndex, playerCount) ||
    value.winnerPlayerIndex === value.payerPlayerIndex ||
    !isValidOrdinaryHandTile(value.winningTile) ||
    !Array.isArray(value.concealedTiles) ||
    !value.concealedTiles.every(isValidOrdinaryHandTile) ||
    !Array.isArray(value.melds) ||
    !value.melds.every(isValidMeld) ||
    !Array.isArray(value.flowers) ||
    !value.flowers.every(isValidFlowerTile) ||
    !Array.isArray(value.allMelds) ||
    !value.allMelds.every(isValidMeld) ||
    (value.forcedBasePattern !== 'all-pungs' && value.forcedBasePattern !== 'global-single-wait')
  ) {
    return false;
  }
  const allowedKeys = [
    'source',
    'winnerPlayerIndex',
    'payerPlayerIndex',
    'playerCount',
    'winningTile',
    'concealedTiles',
    'melds',
    'flowers',
    'allMelds',
    'dealerIndex',
    'diHuDeclaration',
    'trigger',
    'forcedBasePattern',
    'discarderPlayerIndex',
    'drawSource',
    'formedFlowerKongDuringReplacement',
  ];
  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) return false;
  if (value.dealerIndex !== undefined && !isPlayerIndex(value.dealerIndex, playerCount))
    return false;
  if (value.diHuDeclaration !== undefined && !isValidDiHuDeclaration(value.diHuDeclaration)) {
    return false;
  }
  const ordinaryEntities = [
    value.winningTile,
    ...value.concealedTiles,
    ...value.melds.flatMap((meld) => meld.tiles),
  ] as OrdinaryHandTile[];
  const entityIds = [
    ...ordinaryEntities.map((tile) => tile.id),
    ...value.flowers.map((tile) => tile.id),
  ];
  if (
    new Set(entityIds).size !== entityIds.length ||
    new Set(value.melds.map((meld) => meld.id)).size !== value.melds.length ||
    new Set(value.allMelds.map((meld) => meld.id)).size !== value.allMelds.length
  )
    return false;
  const faceCounts = new Map<string, number>();
  for (const tile of ordinaryEntities) {
    const key = ordinaryTileFaceKey(ordinaryTileFace(tile));
    faceCounts.set(key, (faceCounts.get(key) ?? 0) + 1);
  }
  if ([...faceCounts.values()].some((count) => count > 4)) return false;
  const winningTile = value.winningTile as OrdinaryHandTile;
  const matchingConcealedCount = (value.concealedTiles as OrdinaryHandTile[]).filter((tile) =>
    isSameOrdinaryTileFace(tile, winningTile),
  ).length;
  if (value.source === 'discard') {
    return (
      isPlayerIndex(value.discarderPlayerIndex, playerCount) &&
      value.discarderPlayerIndex !== value.winnerPlayerIndex &&
      (value.forcedBasePattern === 'global-single-wait') ===
        (value.discarderPlayerIndex === value.payerPlayerIndex) &&
      (value.trigger === 'discard-peng-opportunity' ||
        value.trigger === 'discard-ming-gang-opportunity') &&
      (value.trigger === 'discard-ming-gang-opportunity'
        ? matchingConcealedCount === 3
        : matchingConcealedCount >= 2) &&
      value.drawSource === undefined &&
      value.formedFlowerKongDuringReplacement === undefined
    );
  }
  if (value.source !== 'self-draw' || value.trigger !== 'self-draw-an-gang-opportunity') {
    return false;
  }
  if (value.forcedBasePattern !== 'global-single-wait') return false;
  if (matchingConcealedCount !== 3) return false;
  return value.drawSource === 'flower-replacement'
    ? typeof value.formedFlowerKongDuringReplacement === 'boolean'
    : value.drawSource === 'wall-head' ||
        value.drawSource === 'ming-gang-tail' ||
        value.drawSource === 'an-gang-tail' ||
        value.drawSource === 'bu-gang-tail';
}

function isValidFlowerTile(value: unknown): boolean {
  if (!isRecord(value) || value.category !== 'flower') return false;
  if (value.flowerGroup === 'four-copy') {
    return (
      hasOnlyKeys(value, ['category', 'id', 'flowerGroup', 'flower', 'copy']) &&
      FOUR_COPY_FLOWER_KINDS.some((flower) => flower === value.flower) &&
      FOUR_COPY_INDEXES.some((copy) => copy === value.copy) &&
      value.id === `flower-${String(value.flower)}-${String(value.copy)}`
    );
  }
  if (value.flowerGroup === 'plant') {
    return (
      hasOnlyKeys(value, ['category', 'id', 'flowerGroup', 'flower', 'copy']) &&
      PLANT_FLOWER_KINDS.some((flower) => flower === value.flower) &&
      value.copy === 1 &&
      value.id === `flower-${String(value.flower)}-1`
    );
  }
  return (
    value.flowerGroup === 'season' &&
    hasOnlyKeys(value, ['category', 'id', 'flowerGroup', 'flower', 'copy']) &&
    SEASON_FLOWER_KINDS.some((flower) => flower === value.flower) &&
    value.copy === 1 &&
    value.id === `season-${String(value.flower)}-1`
  );
}

function isApplicableThreeMouthDiHu(context: ThreeMouthForcedHuContext): boolean {
  const declaration = context.diHuDeclaration;
  if (
    !isValidDiHuDeclaration(declaration) ||
    declaration.playerIndex !== context.winnerPlayerIndex ||
    context.dealerIndex === context.winnerPlayerIndex ||
    (context.playerCount === 2 &&
      !declaration.winningTileFaces.some((face) =>
        isSameOrdinaryTileFaceValue(face, ordinaryTileFace(context.winningTile)),
      ))
  ) {
    return false;
  }
  return (
    context.source === 'discard' ||
    context.drawSource === 'wall-head' ||
    context.drawSource === 'ming-gang-tail' ||
    context.drawSource === 'an-gang-tail' ||
    context.drawSource === 'flower-replacement'
  );
}

function getSpecialDiscardScoreTransfers(context: unknown, playerCount = 4) {
  if (!isValidSpecialDiscardScoringContext(context, playerCount)) return [];
  if (playerCount === 2 && context.source === 'follow-discard') return [];
  if (context.source === 'four-winds-gathered') {
    return otherPlayers(context.receiverPlayerIndex, context.playerCount).map(
      (payerPlayerIndex) => ({
        fromPlayerIndex: payerPlayerIndex,
        toPlayerIndex: context.receiverPlayerIndex,
        amount: 10,
      }),
    );
  }
  return otherPlayers(context.payerPlayerIndex, context.playerCount).map((receiverPlayerIndex) => ({
    fromPlayerIndex: context.payerPlayerIndex,
    toPlayerIndex: receiverPlayerIndex,
    amount: 10,
  }));
}

function isValidSpecialDiscardScoringContext(
  value: unknown,
  playerCount = 4,
): value is SpecialDiscardScoringContext {
  if (!isRecord(value) || value.playerCount !== playerCount) return false;
  if (value.source === 'four-winds-gathered') {
    return (
      hasOnlyKeys(value, ['source', 'playerCount', 'receiverPlayerIndex', 'completingWind']) &&
      isPlayerIndex(value.receiverPlayerIndex, playerCount) &&
      WIND_TILE_KINDS.some((wind) => wind === value.completingWind)
    );
  }
  if (value.source !== 'follow-discard' && value.source !== 'four-identical-discards') return false;
  if (
    !isPlayerIndex(value.payerPlayerIndex, playerCount) ||
    !isValidOrdinaryTileFaceValue(value.tileFace)
  )
    return false;
  return value.source === 'four-identical-discards'
    ? hasOnlyKeys(value, ['source', 'playerCount', 'payerPlayerIndex', 'tileFace'])
    : hasOnlyKeys(value, [
        'source',
        'playerCount',
        'payerPlayerIndex',
        'triggeringPlayerIndex',
        'tileFace',
      ]) &&
        isPlayerIndex(value.triggeringPlayerIndex, playerCount) &&
        value.triggeringPlayerIndex !== value.payerPlayerIndex;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPlayerIndex(value: unknown, playerCount = 4): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < playerCount;
}

function isValidOrdinaryTileFaceValue(value: unknown): value is OrdinaryTileFace {
  if (!isRecord(value)) return false;
  return value.category === 'number'
    ? hasOnlyKeys(value, ['category', 'suit', 'rank']) &&
        NUMBER_TILE_SUITS.some((suit) => suit === value.suit) &&
        NUMBER_TILE_RANKS.some((rank) => rank === value.rank)
    : value.category === 'wind' &&
        hasOnlyKeys(value, ['category', 'wind']) &&
        WIND_TILE_KINDS.some((wind) => wind === value.wind);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

// Determine the original legal claims before converting either one into a single hu.
export function discardClaims(
  context: DiscardReactionAvailabilityContext,
  target: OrdinaryHandTile,
) {
  const matching = context.responderConcealedTiles.filter((tile) =>
    isSameOrdinaryTileFace(tile, target),
  );
  const peng =
    (context.playerCount === 2 || context.canDrawFromWallTail) &&
    !context.responderDiHuDeclaration &&
    matching.length >= 2;
  const mingGang =
    matching.length >= 3 &&
    context.canDrawFromWallTail &&
    (!context.responderDiHuDeclaration || preservesDiHuWaitAfterMingGang(context, target));
  const pureOpportunity =
    (context.playerCount === 4 ? matching.length >= 2 : peng || mingGang) &&
    !context.legacyThreeMouth &&
    context.responderMelds.length === 3 &&
    matching.length <= 3 &&
    new Set([...matching.map((t) => t.id), target.id]).size === matching.length + 1 &&
    threePure(context.responderMelds) === category(target);
  const specialResponses: ReactionAvailability['responseTypes'] | null = pureOpportunity
    ? context.responderPassHu
      ? ['pass']
      : ['pass', 'hu']
    : null;
  return { peng, mingGang, specialResponses };
}

export function evaluateThreePureDiscard(context: HuEvaluationContext): HuEvaluation {
  const structure: HuStructure = { type: 'three-pure-forced' };
  const patterns: HuPattern[] = [];
  if (context.melds.every((m) => m.type !== 'peng')) patterns.push('men-qing');
  patterns.push('global-single-wait', 'pure-one-suit');
  if (!context.flowers.length) patterns.push('no-flower');
  if (isApplicableDiHuDeclaration(context, context.playerCount === 4)) patterns.push('di-hu');
  const softFlowerItems = softFlowerBreakdown(context, structure, patterns, false);
  const evaluation = {
    structure,
    patterns,
    hardFlowerCount: context.flowers.length,
    softFlowerItems,
    softFlowerCount: softFlowerItems.reduce((sum, item) => sum + item.count, 0),
  };
  return context.playerCount === 2 ? withSelfDrawFlowers(evaluation) : evaluation;
}

function getNanjingOpenAvailableReactions(
  context: ReactionAvailabilityContext,
): ReactionAvailability {
  const responseTypes: ReactionResponseType[] = ['pass'];
  const targetTile =
    context.source === 'discard'
      ? context.discardedTile.category === 'flower'
        ? null
        : context.discardedTile
      : context.targetTile;
  const claims =
    context.source === 'discard' && targetTile ? discardClaims(context, targetTile) : null;
  if (claims?.specialResponses)
    return {
      playerIndex: context.responderPlayerIndex,
      seat: context.responderSeat,
      responseTypes: claims.specialResponses,
    };
  const payerPlayerIndex =
    context.source === 'discard' ? context.fromPlayerIndex : context.declarerPlayerIndex;

  if (
    targetTile &&
    context.responderPassHu === false &&
    evaluateNanjingOpenHu({
      source: context.source === 'discard' ? 'discard' : 'rob-bu-gang',
      winnerPlayerIndex: context.responderPlayerIndex,
      payerPlayerIndex,
      playerCount: context.playerCount,
      winningTile: targetTile,
      concealedTiles: context.responderConcealedTiles,
      melds: context.responderMelds,
      flowers: context.responderFlowers,
      allMelds: context.allMelds,
      dealerIndex: context.dealerIndex,
      diHuDeclaration: context.responderDiHuDeclaration,
    })
  ) {
    responseTypes.push('hu');
  }

  if (claims?.peng) responseTypes.push('peng');
  if (claims?.mingGang) responseTypes.push('ming-gang');

  return {
    playerIndex: context.responderPlayerIndex,
    seat: context.responderSeat,
    responseTypes,
  };
}

function evaluateNanjingOpenHu(context: HuEvaluationContext): HuEvaluation | null {
  if (context.diHuDeclaration !== undefined && !isValidDiHuDeclaration(context.diHuDeclaration)) {
    return null;
  }
  const structures = huStructures({
    concealedTiles: context.concealedTiles,
    winningTile: context.winningTile,
    melds: context.melds,
  });
  const structure = structures.next().value;
  if (!structure) return null;

  if (context.source === 'self-draw' && context.drawSource === 'initial-dealer') {
    if (context.diHuDeclaration) return null;
    return { structure, patterns: ['tian-hu'], hardFlowerCount: 0, softFlowerCount: 0 };
  }

  const diHu = isApplicableDiHuDeclaration(context);
  if (context.diHuDeclaration !== undefined && !diHu) return null;

  const uniqueWait = isUniqueStructuralWait(context);
  // Compare only legal pattern points. Keep the first tied split for display, but
  // a wait flower must be supported by every split at the winning score.
  let bestStructure = structure;
  let patterns = legalPatterns(context, structure, diHu, uniqueWait);
  const ties: HuStructure[] = [];
  if (context.playerCount !== 2) {
    let highest = patterns ? patternPoints(patterns) : -1;
    for (const option of structures) {
      const candidate = legalPatterns(context, option, diHu, uniqueWait);
      if (!candidate) continue;
      const points = patternPoints(candidate);
      if (points > highest) {
        highest = points;
        bestStructure = option;
        patterns = candidate;
        ties.length = 0;
      } else if (points === highest) ties.push(option);
    }
  }
  if (!patterns) return null;
  const allowWaitFlower = uniqueWait && ties.every((option) => softWaitKind(option, context));
  const softFlowerItems = softFlowerBreakdown(context, bestStructure, patterns, allowWaitFlower);
  return {
    structure: bestStructure,
    patterns,
    hardFlowerCount: context.flowers.length,
    softFlowerCount: softFlowerItems.reduce((total, item) => total + item.count, 0),
    softFlowerItems,
  };
}

function legalPatterns(
  context: HuEvaluationContext,
  structure: HuStructure,
  diHu: boolean,
  uniqueWait: boolean,
): HuPattern[] | null {
  const patterns: HuPattern[] = [];
  const menQing = context.melds.every((meld) => meld.type !== 'peng');
  const allPungs =
    structure.type === 'standard' &&
    structure.concealedMelds.every((meld) => meld.type === 'triplet');
  const globalSingleWait =
    structure.type === 'standard' &&
    context.melds.length === 4 &&
    context.concealedTiles.length === 1;
  const allTiles = [
    ...context.concealedTiles,
    context.winningTile,
    ...context.melds.flatMap((meld) => meld.tiles),
  ];
  const numberSuits = new Set(
    allTiles.filter((tile) => tile.category === 'number').map((tile) => tile.suit),
  );
  const hasWinds = allTiles.some((tile) => tile.category === 'wind');
  const pureOneSuit = numberSuits.size === 1 && !hasWinds;
  const mixedOneSuit = numberSuits.size === 1 && hasWinds;
  const pressureAbsolute =
    uniqueWait &&
    context.allMelds.some(
      (meld) =>
        (meld.type === 'peng' || meld.type === 'bu-gang') &&
        meld.tiles[0] &&
        ordinaryTileFaceKey(ordinaryTileFace(meld.tiles[0])) ===
          ordinaryTileFaceKey(ordinaryTileFace(context.winningTile)),
    );

  if (menQing) patterns.push('men-qing');
  if (globalSingleWait) patterns.push('global-single-wait');
  else if (allPungs) patterns.push('all-pungs');
  if (mixedOneSuit) patterns.push('mixed-one-suit');
  if (pureOneSuit) patterns.push('pure-one-suit');
  if (structure.type === 'seven-pairs') patterns.push('seven-pairs');
  if (structure.type === 'dragon-seven-pairs') patterns.push('dragon-seven-pairs');
  if (context.flowers.length === 0) patterns.push('no-flower');
  if (pressureAbsolute) patterns.push('pressure-absolute');
  if (diHu) patterns.push('di-hu');
  if (context.source === 'self-draw') {
    if (
      context.drawSource === 'ming-gang-tail' ||
      context.drawSource === 'an-gang-tail' ||
      context.drawSource === 'bu-gang-tail' ||
      (context.drawSource === 'flower-replacement' && context.formedFlowerKongDuringReplacement)
    ) {
      patterns.push('gang-kai');
    } else if (context.drawSource === 'flower-replacement') {
      patterns.push('hua-kai');
    }
  }

  const qualifiesWithoutHardFlowers =
    menQing ||
    allPungs ||
    globalSingleWait ||
    mixedOneSuit ||
    pureOneSuit ||
    structure.type === 'seven-pairs' ||
    structure.type === 'dragon-seven-pairs';
  if (!qualifiesWithoutHardFlowers && context.flowers.length < 4) return null;

  return patterns;
}

function softFlowerBreakdown(
  context: HuEvaluationContext,
  structure: HuStructure,
  patterns: readonly HuPattern[],
  allowWaitFlower: boolean,
): SoftFlowerItem[] {
  const items: SoftFlowerItem[] = [];
  const add = (kind: SoftFlowerKind, count: number) => {
    if (count > 0) items.push({ kind, count });
  };
  const allTiles = [
    ...context.concealedTiles,
    context.winningTile,
    ...context.melds.flatMap((m) => m.tiles),
  ];
  const numberSuitCount = new Set(
    allTiles.filter((t) => t.category === 'number').map((t) => t.suit),
  ).size;
  if (
    !patterns.includes('mixed-one-suit') &&
    !patterns.includes('pure-one-suit') &&
    numberSuitCount === 2
  )
    add('missing-suit', 1);
  add(
    'exposed-kong',
    context.melds.filter((m) => m.type === 'ming-gang' || m.type === 'bu-gang').length,
  );
  add('concealed-kong', context.melds.filter((m) => m.type === 'an-gang').length * 2);
  add(
    'wind-triplet',
    context.melds.filter((m) => m.tiles[0]?.category === 'wind').length +
      (structure.type === 'standard'
        ? structure.concealedMelds.filter(
            (m) => m.type === 'triplet' && m.tileFace.category === 'wind',
          ).length
        : 0),
  );
  if (
    allowWaitFlower &&
    !patterns.some((p) =>
      [
        'all-pungs',
        'global-single-wait',
        'seven-pairs',
        'dragon-seven-pairs',
        'pressure-absolute',
      ].includes(p),
    )
  ) {
    const wait = softWaitKind(structure, context);
    if (wait) add(wait, 1);
  }
  return items;
}
function softWaitKind(
  structure: HuStructure,
  context: HuEvaluationContext,
): SoftFlowerKind | undefined {
  if (structure.type !== 'standard') return;
  const winningFace = ordinaryTileFace(context.winningTile);
  const winningKey = ordinaryTileFaceKey(winningFace);
  if (
    ordinaryTileFaceKey(structure.pair) === winningKey &&
    context.concealedTiles.filter((t) => ordinaryTileFaceKey(ordinaryTileFace(t)) === winningKey)
      .length === 1
  )
    return 'single-wait';
  if (winningFace.category !== 'number') return;
  for (const meld of structure.concealedMelds) {
    if (meld.type !== 'sequence') continue;
    const ranks = meld.tiles.map((t) => (t.category === 'number' ? t.rank : 0));
    const index = meld.tiles.findIndex((t) => ordinaryTileFaceKey(t) === winningKey);
    if (index === 1) return 'closed-wait';
    if ((ranks[0] === 1 && index === 2) || (ranks[0] === 7 && index === 0)) return 'edge-wait';
  }
}

function isUniqueStructuralWait(context: HuEvaluationContext): boolean {
  return (
    getWinningTileFaces({
      concealedTiles: context.concealedTiles,
      melds: context.melds,
    })?.length === 1
  );
}

function isApplicableDiHuDeclaration(context: HuEvaluationContext, special = false): boolean {
  const declaration = context.diHuDeclaration;
  return (
    isValidDiHuDeclaration(declaration) &&
    hasValidDiHuHuSource(context) &&
    declaration.playerIndex === context.winnerPlayerIndex &&
    Number.isInteger(context.dealerIndex) &&
    context.dealerIndex !== context.winnerPlayerIndex &&
    (special ||
      declaration.winningTileFaces.some((face) =>
        isSameOrdinaryTileFaceValue(face, ordinaryTileFace(context.winningTile)),
      ))
  );
}

function hasValidDiHuHuSource(context: HuEvaluationContext): boolean {
  if (context.source !== 'self-draw') return true;
  if (context.drawSource === 'flower-replacement') {
    return typeof context.formedFlowerKongDuringReplacement === 'boolean';
  }
  return (
    (context.drawSource === 'wall-head' ||
      context.drawSource === 'ming-gang-tail' ||
      context.drawSource === 'an-gang-tail') &&
    !Object.prototype.hasOwnProperty.call(context, 'formedFlowerKongDuringReplacement')
  );
}

function preservesDiHuWaitAfterMingGang(
  context: Extract<ReactionAvailabilityContext, { source: 'discard' }>,
  targetTile: OrdinaryHandTile,
): boolean {
  const declaration = context.responderDiHuDeclaration;
  if (!isValidDiHuDeclaration(declaration)) return false;
  const selected = context.responderConcealedTiles
    .filter((tile) => isSameOrdinaryTileFace(tile, targetTile))
    .slice(0, 3);
  if (selected.length !== 3) return false;
  const selectedIds = new Set(selected.map((tile) => tile.id));
  const waits = getWinningTileFaces({
    concealedTiles: context.responderConcealedTiles.filter((tile) => !selectedIds.has(tile.id)),
    melds: [
      ...context.responderMelds,
      {
        id: 'di-hu-ming-gang-query',
        type: 'ming-gang',
        tiles: [...selected, targetTile],
        claimedTileId: targetTile.id,
        fromPlayerIndex: context.fromPlayerIndex,
      },
    ],
  });
  return waits !== null && sameWaitFaces(waits, declaration.winningTileFaces);
}

function isValidDiHuDeclaration(
  value: unknown,
): value is NonNullable<HuEvaluationContext['diHuDeclaration']> {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['playerIndex', 'winningTileFaces']) ||
    !isPlayerIndex(value.playerIndex) ||
    !Array.isArray(value.winningTileFaces)
  ) {
    return false;
  }
  const faces = value.winningTileFaces;
  return (
    faces.length > 0 &&
    faces.every(isValidOrdinaryTileFace) &&
    new Set(faces.map(ordinaryTileFaceKey)).size === faces.length &&
    faces.every(
      (face, index) => index === 0 || compareOrdinaryTileFaces(faces[index - 1]!, face) < 0,
    )
  );
}

function compareOrdinaryTileFaces(left: OrdinaryTileFace, right: OrdinaryTileFace): number {
  const ordered = [
    ...NUMBER_TILE_SUITS.flatMap((suit) =>
      NUMBER_TILE_RANKS.map((rank): OrdinaryTileFace => ({ category: 'number', suit, rank })),
    ),
    ...WIND_TILE_KINDS.map((wind): OrdinaryTileFace => ({ category: 'wind', wind })),
  ];
  return (
    ordered.findIndex((face) => isSameOrdinaryTileFaceValue(face, left)) -
    ordered.findIndex((face) => isSameOrdinaryTileFaceValue(face, right))
  );
}

function sameWaitFaces(
  left: readonly OrdinaryTileFace[],
  right: readonly OrdinaryTileFace[],
): boolean {
  return (
    left.length === right.length &&
    left.every((face, index) =>
      right[index] ? isSameOrdinaryTileFaceValue(face, right[index]) : false,
    )
  );
}

function isSameOrdinaryTileFaceValue(left: OrdinaryTileFace, right: OrdinaryTileFace): boolean {
  return ordinaryTileFaceKey(left) === ordinaryTileFaceKey(right);
}

function otherPlayers(playerIndex: number, playerCount: number): number[] {
  return Array.from({ length: playerCount }, (_, index) => index).filter(
    (index) => index !== playerIndex,
  );
}
