import { tileForFace } from '../../hu.js';
import { threePure } from '../../meld.js';
import { forcedPatterns } from '../../packages.js';
import { SEATS } from '../../player.js';
import { getRuleSet } from '../../rules/index.js';
import {
  discardClaims,
  evaluateThreePureDiscard,
  forcedPackageTransfers,
} from '../../rules/nanjing-open.js';
import { FOUR_COPY_INDEXES } from '../../state.js';
import type { ScoreTransfer } from '../../state.js';
import { faces } from '../discard.js';
import type { AiObservation } from '../observation.js';
import { publicMouth } from '../peng.js';
import { faceIndex } from '../shanten.js';

// A standing hand, before the hypothetical winning tile. Index by trigger, not payer.
export function quote(o: AiObservation, index: number) {
  const { playerIndex: winner, hand, melds, flowers, allMelds, dealerIndex } = o;
  if (o.knownCounts[index] === 4) return SEATS.map(() => null);
  const winningTile = FOUR_COPY_INDEXES.map((c) => tileForFace(faces[index]!, c)).find(
    (t) =>
      !hand.some((h) => h.id === t.id) && !allMelds.some((m) => m.tiles.some((h) => h.id === t.id)),
  );
  if (!winningTile) throw Error('Missing unseen face');
  const rules = getRuleSet('nanjing-open'),
    mouth = publicMouth(o),
    pure = threePure(melds);
  const matching = hand.filter((t) => faceIndex(t) === index).length;
  const common = { winnerPlayerIndex: winner, playerCount: 4 };
  const context = {
    ...common,
    winningTile,
    concealedTiles: hand,
    melds,
    flowers,
    allMelds,
    dealerIndex,
    diHuDeclaration: o.diHuDeclaration,
  };
  function receipt(kind: string, transfers: readonly ScoreTransfer[]) {
    const income = transfers.reduce(
      (n, t) =>
        n + t.amount * (Number(t.toPlayerIndex === winner) - Number(t.fromPlayerIndex === winner)),
      0,
    );
    if (!Number.isFinite(income) || income <= 0) throw Error('Invalid B receipt');
    return { kind, income, payers: transfers.map((t) => t.fromPlayerIndex) };
  }
  return SEATS.map((_, source) => {
    const self = source === winner;
    if (self ? o.wallCount <= 20 - o.visibleFlowers : o.passHu) return null;
    const origin = self
      ? { source: 'self-draw' as const, drawSource: 'wall-head' as const }
      : { source: 'discard' as const, payerPlayerIndex: source };
    if (mouth.status === 'active' && (self ? matching === 3 : matching >= 2)) {
      const payerPlayerIndex = mouth.payerPlayerIndex;
      const result = rules.getThreeMouthForcedHuResolution({
        ...context,
        payerPlayerIndex,
        ...(self
          ? {
              source: 'self-draw' as const,
              drawSource: 'wall-head' as const,
              trigger: 'self-draw-an-gang-opportunity' as const,
              forcedBasePattern: 'global-single-wait' as const,
            }
          : {
              source: 'discard' as const,
              discarderPlayerIndex: source,
              trigger:
                matching === 3 && o.wallCount > 0
                  ? ('discard-ming-gang-opportunity' as const)
                  : ('discard-peng-opportunity' as const),
              forcedBasePattern:
                source === payerPlayerIndex
                  ? ('global-single-wait' as const)
                  : ('all-pungs' as const),
            }),
      });
      if (!result) throw Error('Rejected three-mouth projection');
      return receipt('mouth-special', result.transfers);
    }
    if (
      !self &&
      pure &&
      matching >= 2 &&
      discardClaims(
        {
          source: 'discard',
          playerCount: 4,
          responderPlayerIndex: winner,
          responderSeat: SEATS[winner]!,
          responderConcealedTiles: hand,
          responderMelds: melds,
          responderFlowers: flowers,
          responderPassHu: false,
          allMelds,
          dealerIndex,
          responderDiHuDeclaration: o.diHuDeclaration,
          fromPlayerIndex: source,
          discardedTile: winningTile,
          canDrawFromWallTail: o.wallCount > 0,
        },
        winningTile,
      ).specialResponses?.includes('hu')
    ) {
      const evaluation = evaluateThreePureDiscard({
        ...context,
        source: 'discard',
        payerPlayerIndex: source,
      });
      return receipt('pure-special', forcedPackageTransfers(evaluation, winner, source));
    }
    const evaluation = rules.evaluateHu({ ...context, ...origin });
    if (!evaluation) return null;
    // Same priority as packageNaturalWins, without constructing a hidden GameState.
    const p = evaluation.patterns;
    if (mouth.status === 'active' && p.includes('all-pungs')) {
      const patterns = forcedPatterns(p, self || source === mouth.payerPlayerIndex, false);
      return receipt(
        'mouth-natural',
        forcedPackageTransfers({ ...evaluation, patterns }, winner, mouth.payerPlayerIndex),
      );
    }
    if (!self && pure && (pure === 'wind' || p.includes('pure-one-suit'))) {
      const patterns =
        pure === 'wind' || p.includes('all-pungs') ? forcedPatterns(p, true, pure === 'wind') : p;
      return receipt(
        'pure-natural',
        forcedPackageTransfers({ ...evaluation, patterns }, winner, source),
      );
    }
    return receipt('natural', rules.getHuScoreTransfers({ ...common, ...origin, evaluation }));
  });
}
