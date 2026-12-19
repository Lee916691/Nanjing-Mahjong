export {
  FLOWER_TILE_KINDS,
  FOUR_COPY_FLOWER_KINDS,
  FOUR_COPY_INDEXES,
  GAME_CORE_MODULE,
  NUMBER_TILE_RANKS,
  NUMBER_TILE_SUITS,
  PLANT_FLOWER_KINDS,
  SEASON_FLOWER_KINDS,
  WIND_TILE_KINDS,
} from './state.js';
export type {
  DrawTileFromWallResult,
  DrawnTileResolutionResult,
  DiHuDeclaration,
  DiHuDeclarationState,
  DiHuDecisionAvailability,
  FlowerReplacementResult,
  FlowerKongKind,
  FlowerTile,
  FlowerTileId,
  FlowerTileKind,
  FourCopyFlowerTile,
  FourCopyFlowerTileId,
  FourCopyFlowerKind,
  FourCopyIndex,
  GamePhase,
  GameState,
  HandProgressFacts,
  ActiveGangPackageState,
  GangPackageState,
  ThreeMouthPlayerState,
  ThreeMouthState,
  ThreeMouthHuResolution,
  HandResult,
  DrawHandResult,
  WinHandResult,
  SinglePayerWinHandResult,
  SelfDrawWinHandResult,
  WinHandWinner,
  HuEvaluation,
  HuPattern,
  HuSource,
  SelfDrawSource,
  SelfDrawProvenance,
  MahjongTile,
  NumberTile,
  NumberTileId,
  NumberTileRank,
  NumberTileSuit,
  OrdinaryHandTile,
  OrdinaryTileFace,
  PlantFlowerTile,
  PlantFlowerTileId,
  PendingAction,
  PendingActionType,
  PendingAnGangScoringEvent,
  PendingBuGangIntent,
  PendingBuGangScoringEvent,
  PendingFlowerKongScoringEvent,
  PendingMingGangScoringEvent,
  PendingHuScoringEvent,
  PendingSinglePayerHuScoringEvent,
  PendingSelfDrawHuScoringEvent,
  PendingScoringEvent,
  PendingSpecialDiscardScoringEvent,
  PendingFollowDiscardScoringEvent,
  PendingFourIdenticalDiscardsScoringEvent,
  PendingFourWindsGatheredScoringEvent,
  SpecialDiscardScoringSource,
  SpecialDiscardTrackingState,
  FollowDiscardState,
  WindDiscardSequence,
  LastDiscard,
  PlantFlowerKind,
  ReactionAvailability,
  ReactionResponder,
  ReactionResponse,
  ReactionWindow,
  ReactionWindowBase,
  DiscardReactionWindow,
  BuGangReactionWindow,
  ReactionWindowStatus,
  ScoringEventCreationStage,
  ScoreTransfer,
  SeasonFlowerTile,
  SeasonFlowerTileId,
  SeasonFlowerKind,
  SinglePlayerFlowerReplacementInput,
  SinglePlayerFlowerReplacementResult,
  Tile,
  TileId,
  TileWall,
  TurnStage,
  Wall,
  WindTile,
  WindTileId,
  WindTileKind,
} from './state.js';

export {
  DEFAULT_RULE_SET_ID,
  NANJING_OPEN_RULE_SET,
  NANJING_OPEN_DUO_RULE_SET,
  RULE_SET_REGISTRY,
  getRuleSet,
  isRuleSetId,
  listRuleSets,
} from './rules/index.js';
export type {
  AnGangScoringContext,
  BuGangReactionAvailabilityContext,
  BuGangScoringContext,
  DiscardReactionAvailabilityContext,
  FlowerKongScoringContext,
  HuEvaluationContext,
  HuScoringContext,
  ThreeMouthForcedHuContext,
  ThreeMouthForcedHuResolution,
  MingGangScoringContext,
  ReactionAvailabilityContext,
  SpecialDiscardScoringContext,
  RuleSet,
  RuleSetId,
} from './rules/index.js';

export { SEATS, createInitialPlayers } from './player.js';
export { isValidHandResult, isValidPendingHuScoringEvent } from './hu.js';
export { getThreePureDiscardResponses, reactionOffers } from './reducer.js';
export { threePure } from './packages.js';
export type { BuGangDrawProvenance, DiscardRecord, PlayerState, Seat } from './player.js';
export type { Meld, MeldType } from './meld.js';

export type {
  ClaimReactionAction,
  DeclareAnGangAction,
  DeclareBuGangAction,
  DeclareSelfDrawHuAction,
  DiscardAction,
  DrawAction,
  GameAction,
  PassReactionAction,
  ReactionAction,
  ReactionResponseType,
  ResolveReactionWindowAction,
  SubmitDiHuDecisionAction,
  DiHuDecision,
  SubmitReactionAction,
  StartGameAction,
} from './actions.js';
export type { GameCreationOptions, RuleSetOptions, StartGameOptions } from './options.js';

export {
  createNanjingMahjongDeck,
  createNanjingMahjongTileWall,
  createTileWall,
  drawTileFromWallHead,
  drawTileFromWallTail,
  getAvailableAnGangs,
  getAvailableBuGangs,
  isFlowerTile,
  isNumberTile,
  isOrdinaryHandTile,
  isWindTile,
  replaceFlowersForSinglePlayer,
  requiresFlowerReveal,
  resolveDrawnTileWithFlowerReplacement,
  getAvailableSelfDrawHu,
  getAvailableDiHuDecision,
  getDiscardCandidates,
} from './reducer.js';
export type { AvailableBuGang, SelfDrawHuAvailability } from './reducer.js';

export {
  evaluateHuStructure,
  getWinningTileFaces,
  ordinaryTileFace,
  ordinaryTileFaceKey,
} from './hu.js';
export type {
  DragonSevenPairsHuStructure,
  HuConcealedMeld,
  HuSequence,
  HuStructure,
  HuStructureInput,
  WinningTileFacesInput,
  HuTriplet,
  SevenPairsHuStructure,
  StandardHuStructure,
  ThreeMouthForcedHuStructure,
  ThreeMouthSpecialHuTrigger,
} from './hu.js';

export {
  advanceTurn,
  applyAction,
  createGame,
  createInitialGame,
  gameEngine,
  startGame,
} from './engine.js';
export type { GameEngine } from './engine.js';

export {
  applyGameActionToMatch,
  completeCurrentHand,
  createInitialHandForMatch,
  createMatch,
  prepareNextHand,
  settlePendingScoringEvents,
  startCurrentHand,
  startMatch,
} from './match.js';
export type {
  CompletedHandResult,
  DealerTransition,
  CompletedHandSummary,
  CreateInitialHandForMatchOptions,
  HandCompletion,
  HandCompletionReason,
  HandStatus,
  MatchCreationOptions,
  MatchState,
  MatchStatus,
  StartMatchOptions,
} from './match.js';

export { explainNanjingScore } from './score-explanation.js';
export type { ScoreBreakdown } from './score-explanation.js';

export {
  decideBot,
  decideDiscardTurn,
  decideReactionTurn,
  practiceStrategy,
} from './ai/strategy.js';
export {
  defaultRoomBotVersion,
  getRoomBot,
  roomBotName,
  roomBotOptions,
} from './ai/public-strategies.js';
export type { RoomBotPengPlan } from './ai/public-strategies.js';
export type { DefenseDiagnostic } from './ai/defense.js';
export { chooseDiscard, evaluateDiscards } from './ai/discard.js';
export { createAiObservation } from './ai/observation.js';
export * from './rules/hongzhong.js';
export { decideHongYuque, hongYuque, hongWaits } from './ai/hongzhong-yuque.js';
export type { AiObservation } from './ai/observation.js';
