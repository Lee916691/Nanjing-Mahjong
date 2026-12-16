import { classifyMouth } from './ai-mouth-metrics.mjs';
import { observeTransition, observeDiscard, finishChanges } from './ai-defense-metrics.mjs';
import { performance } from 'node:perf_hooks';
import {
  applyAction,
  createAiObservation,
  createMatch,
  prepareNextHand,
  completeCurrentHand,
  settlePendingScoringEvents,
  practiceStrategy,
  decideBot,
  decideDiscardTurn,
  decideReactionTurn,
} from '@nanjing-mahjong/game-core';
import { legacyDiscard } from '../packages/game-core/dist/ai/legacy.js';
import { chooseDiscard as v1 } from '../packages/game-core/dist/ai/discard-v1.js';
import { standingShape } from '../packages/game-core/dist/ai/discard.js';
import {
  paceStrategy,
  paceTurns,
  plainStrategy,
  plainTurns,
} from '../packages/game-core/dist/ai/tingfeng/pace.js';
import { routeStrategy, routeTurns } from '../packages/game-core/dist/ai/tingfeng/routes.js';
import { pengStrategy } from '../packages/game-core/dist/ai/peng.js';
import {
  expectationStrategy,
  expectationTurns,
} from '../packages/game-core/dist/ai/tingfeng-expectation.js';
import {
  noRetreatStrategy,
  noRetreatTurns,
  searchStrategy,
  searchTurns,
} from '../packages/game-core/dist/ai/tingfeng-search.js';
import { speedStrategy, speedTurns } from '../packages/game-core/dist/ai/tingfeng-speed.js';
import { tingfengStrategy, tingfengTurns } from '../packages/game-core/dist/ai/tingfeng.js';

import {
  kongStrategy,
  decideV12DiHu,
  decideV12Discard,
  decideV12Reaction,
} from '../packages/game-core/dist/ai/kong.js';

import { reactionMetrics, diHuMetrics, discardMetrics, kongLedger } from './ai-kong-metrics.mjs';

import {
  defenseStrategy,
  decideV13Discard,
  decideV13Reaction,
} from '../packages/game-core/dist/ai/defense.js';

import { balancedStrategy, balancedTurns } from '../packages/game-core/dist/ai/balanced-defense.js';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';
import {
  yuque151Strategy,
  yuque151Turns,
  yuque20Version,
} from '../packages/game-core/dist/ai/yuque-151.js';
import { attackTurns } from '../packages/game-core/dist/ai/attack-turns.js';
import {
  offenseTurns,
  yuque142Turns,
  yuque142Version,
  yuque15Turns,
  yuque15Version,
} from '../packages/game-core/dist/ai/offense.js';
const release20 = { ...yuque151Strategy, name: 'AI_V2_0', version: yuque20Version };
const kongTurns = new Map([
  [tingfengStrategy, tingfengTurns],
  [speedStrategy, speedTurns],
  [searchStrategy, searchTurns],
  [noRetreatStrategy, noRetreatTurns],
  [expectationStrategy, expectationTurns],
  [routeStrategy, routeTurns],
  [paceStrategy, paceTurns],
  [plainStrategy, plainTurns],
  [yuque151Strategy, yuque151Turns],
  [release20, yuque151Turns],
  [kongStrategy, { reaction: decideV12Reaction, discard: decideV12Discard }],
  [defenseStrategy, { reaction: decideV13Reaction, discard: decideV13Discard }],
  [balancedStrategy, balancedTurns],
]);
const usesKongs = (p) => kongTurns.has(p);
export const strategies = new Map();
export function register(strategy) {
  if (strategies.has(strategy.name) || typeof strategy.choose !== 'function' || !strategy.version)
    throw Error('Invalid or duplicate strategy');
  strategies.set(strategy.name, strategy);
}
register({
  name: 'LegacyAI',
  version: 'c869322',
  choose: (o) => legacyDiscard(o.legalDiscards).id,
});
register({ name: 'AI_V1_0', version: '1.0', choose: v1 });
register(practiceStrategy);
register(tingfengStrategy);
register(speedStrategy);
register(searchStrategy);
register(noRetreatStrategy);
register(expectationStrategy);
register(routeStrategy);
register(paceStrategy);
register(plainStrategy);
register(yuque151Strategy);
register(release20);
register(pengStrategy);
register(kongStrategy);
register(defenseStrategy);
register(balancedStrategy);
for (const [label, window] of [
  ['A', 0],
  ['B', 2],
  ['C', 4],
  ['A_M', 0],
]) {
  const p = { ...balancedStrategy, name: 'AI_V1_4_' + label, version: '1.4-dev-' + label };
  register(p);
  kongTurns.set(p, attackTurns(window, label === 'A_M' ? 0.5 : 0));
}

for (const arm of ['A', 'B', 'C', 'D1', 'D']) {
  const p = {
    ...balancedStrategy,
    name: 'AI_OFFENSE_' + arm,
    version: 'offense-dev-' + (arm === 'D' ? 'D123' : arm === 'D1' ? 'D' : arm),
  };
  register(p);
  kongTurns.set(p, offenseTurns(arm));
}

for (const arm of ['T', 'S', 'TS']) {
  const p = { ...balancedStrategy, name: 'AI_V1_4_2_' + arm, version: '1.4.2-dev-' + arm };
  register(p);
  kongTurns.set(p, offenseTurns(arm));
}

const routes143 = { ...balancedStrategy, name: 'AI_V1_4_3_ROUTES', version: '1.4.3-dev-routes' };
register(routes143);
kongTurns.set(routes143, yuque15Turns());

const release142 = { ...balancedStrategy, name: 'AI_V1_4_2', version: yuque142Version };
register(release142);
kongTurns.set(release142, yuque142Turns());

const release15 = { ...balancedStrategy, name: 'AI_V1_5', version: yuque15Version };
register(release15);
kongTurns.set(release15, yuque15Turns());

// Only the offline V1.5 runner opts in. Room policies and older benchmarks never load these arms.
export function registerV15(arm, turns) {
  if (
    !/^[MBCDEFG]$/.test(arm) ||
    typeof turns?.discard !== 'function' ||
    typeof turns?.reaction !== 'function'
  )
    throw Error('Invalid V1.5 arm');
  const strategy = { ...balancedStrategy, name: `AI_V1_5_${arm}`, version: `1.5-dev-${arm}` };
  register(strategy);
  kongTurns.set(strategy, turns);
  return strategy.name;
}

export function rng(seed) {
  const next = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    z ^= z + Math.imul(z ^ (z >>> 7), 61 | z);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  next.state = () => seed;
  return next;
}
export function assignment(candidate, baseline, index, rotate) {
  return Array.from({ length: 4 }, (_, s) =>
    s === (rotate ? index % 4 : 0) ? candidate : baseline,
  );
}
const increment = (map, k, n = 1) => {
  map[k] = (map[k] ?? 0) + n;
};
// Fixed, merging-friendly histograms. None of these values feed a strategy.
function pengMetrics(stats, key, value, n = 1) {
  increment(stats.pengDetails, `${key}:${value}`, n);
}
function pengOpportunity(game, w, seat, response, analysis, stats) {
  const legal = w.availableReactions.find((r) => r.playerIndex === seat).responseTypes;
  if (
    w.source !== 'discard' ||
    !legal.includes('peng') ||
    !legal.includes('pass') ||
    legal.includes('hu') ||
    legal.includes('ming-gang')
  )
    return;
  const player = game.players[seat];
  const hard = player.flowers.length;
  const wall = Math.min(3, Math.floor(game.wall.length / 20));
  const source = ['', 'upstream', 'opposite', 'downstream'][(seat - w.fromPlayerIndex + 4) % 4];
  const keys = [
    'total',
    `flowers/${hard}`,
    `wall/${wall}`,
    `source/${source}`,
    `melds/${player.melds.length ? 'existing' : 'first'}`,
  ];
  for (const key of keys) pengMetrics(stats, key, response === 'pass' ? 'pass' : 'requested');
  if (analysis?.pass && analysis.pengValue !== undefined) {
    const gap = analysis.pengValue - analysis.pass.value;
    const bucket = [-25, -10, -5, -1, 0, 1, 5, 10, 25].find((b) => gap < b) ?? '25+';
    pengMetrics(stats, `gap/${response}`, bucket);
    if (analysis.peng) {
      const ds = analysis.peng.shanten - analysis.pass.shanten;
      const de = analysis.peng.effectiveTileCount - analysis.pass.effectiveTileCount;
      pengMetrics(stats, `modelShanten/${response}`, ds);
      pengMetrics(stats, `modelEffective/${response}`, de);
      const gate = analysis.pass.flowerChance;
      const band =
        gate === 0 ? '0' : gate === 1 ? '1' : gate < 0.25 ? '<.25' : gate < 0.75 ? '<.75' : '<1';
      pengMetrics(stats, `gate/${Math.min(hard, 4)}/${band}`, response);
      pengMetrics(
        stats,
        `modelShape/${response}`,
        ds < 0
          ? 'faster'
          : ds > 0
            ? 'slower'
            : de > 0
              ? 'same-more-live'
              : de < 0
                ? 'same-fewer-live'
                : 'same',
      );
    }
  }
  return response === 'peng' ? { keys, seat } : undefined;
}
function recordPengResolution(before, after, window, claims, stats) {
  let accepted;
  for (const { keys, seat } of claims) {
    const s = stats[seat];
    const old = before.players[seat];
    const player = after.players[seat];
    const meld = player.melds.at(-1);
    const applied =
      player.melds.length === old.melds.length + 1 &&
      meld.type === 'peng' &&
      meld.claimedTileId === window.discardedTile.id;
    for (const key of keys) pengMetrics(s, key, applied ? 'accepted' : 'overridden');
    if (!applied) continue;
    if (
      before.threeMouthState[seat].status !== 'active' &&
      after.threeMouthState[seat].status === 'active'
    )
      pengMetrics(s, 'mechanism', 'three-mouth-formed');
    const group = (m) => m.tiles[0].suit ?? m.tiles[0].category;
    if (player.melds.length === 3 && player.melds.every((m) => group(m) === group(meld)))
      pengMetrics(s, 'mechanism', 'three-pure-formed');
    if (player.melds.length === 4) pengMetrics(s, 'mechanism', 'global-formed');
    if (after.result?.type === 'package' && after.result.kind === 'three-pure')
      pengMetrics(s, 'mechanism', 'three-pure-settled');
    if (after.phase !== 'ended')
      accepted = { seat, shape: standingShape(createAiObservation(before, seat)) };
  }
  return accepted;
}
function counters(evaluation) {
  return {
    net: 0,
    netSquares: 0,
    hands: 0,
    wins: 0,
    selfDraw: 0,
    discardWins: 0,
    discharges: 0,
    discardLoss: 0,
    robLoss: 0,
    draws: 0,
    drawReady: 0,
    drawLegal: 0,
    structReady: 0,
    legalReady: 0,
    structTurn: 0,
    legalTurn: 0,
    firstEffective: 0,
    peng: 0,
    mingGang: 0,
    anGang: 0,
    buGang: 0,
    diHu: 0,
    patterns: {},
    specialLoss: {},
    stages: {},
    effectiveByStage: {},
    calls: 0,
    ms: 0,
    maxMs: 0,
    latencyUs: {},
    fallbacks: 0,
    ...(evaluation && {
      winIncome: 0,
      patternIncome: {},
      specialIncome: {},
      specialCount: {},
      pengDetails: {},
    }),
  };
}
function specialLossKind(event, before) {
  if (event.type === 'package-resolved') return event.result.kind;
  if (event.type === 'special-discard') return event.source;
  if (event.type !== 'hu-resolved') return event.type;
  if (event.threeMouthResolution) return 'three-mouth';
  if (event.packageKind) return event.packageKind;
  if (event.source === 'self-draw' && before.gangPackage.status === 'active') return 'gang-package';
}
function sampleTime(stats, ms) {
  stats.calls++;
  stats.ms += ms;
  stats.maxMs = Math.max(stats.maxMs, ms);
  increment(stats.latencyUs, Math.ceil(ms * 1000));
}
export function simulate({
  seed,
  seats,
  stepLimit = 3000,
  handLimit = 512,
  firstHandOnly = false,
  debug,
  onTrace,
  attackProbe,
  discardLatency,
  attackEvaluation,
  onAttackChange,
  eachAttackChange,
  auditStep,
  auditPlan,
  handAudit,
  evaluation,
  kongMetrics,
  defenseMetrics,
  paired,
  mouthMetrics,
  fork,
}) {
  const policies = seats.map((name) => {
    const p = strategies.get(name);
    if (!p) throw Error('Unknown AI ' + name);
    return p;
  });
  const random = rng(seed),
    policyRandom = seats.map((_, i) => rng(fork?.random[i] ?? seed ^ (0x172bd + i)));
  const turnsBySeat = policies.map((policy) => {
    const turns = kongTurns.get(policy);
    return handAudit?.wrapTurns?.(turns) ?? turns;
  });
  const dealerIndex = Math.floor(random() * 4);
  let match = fork?.match ?? createMatch({ ruleSetId: 'nanjing-open', dealerIndex });
  const wallSeeds = [];
  const pairSeats = paired?.map((v) => seats.indexOf(v));
  const pairedHands = [];
  const stats = seats.map(() => counters(evaluation)),
    history = [],
    fallbackEvents = [];
  const changes = [],
    handRecords = [];
  if (attackEvaluation) for (const s of stats) s.attackDetails = {};
  if (defenseMetrics) for (const s of stats) s.defense = {};
  if (kongMetrics) for (const s of stats) s.kongDetails = {};
  let steps = 0;
  const initial = [...match.cumulativeScores];
  let diagnostic;
  const startTime = performance.now();
  try {
    while (match.status !== 'completed') {
      if (match.currentHandIndex >= handLimit) throw Error('Match hand limit');
      if (!fork) {
        const wall = [...match.currentHand.wall];
        const wallSeed = Math.floor(random() * 4294967296),
          shuffle = rng(wallSeed);
        if (evaluation) wallSeeds.push(wallSeed);
        for (let i = wall.length - 1; i > 0; i--) {
          const j = Math.floor(shuffle() * (i + 1));
          [wall[i], wall[j]] = [wall[j], wall[i]];
        }
        match = {
          ...match,
          currentHand: { ...match.currentHand, wall },
          status: 'playing',
          currentHandStatus: 'playing',
        };
      }
      handAudit?.start(
        match,
        policyRandom.map((r) => r.state()),
      );
      const beforeScores = match.cumulativeScores,
        turns = [0, 0, 0, 0],
        first = [false, false, false, false],
        legal = [...first];
      const naturalDraws = [0, 0, 0, 0],
        firstOneAway = [null, null, null, null];
      const pendingAttack = new Map();
      let firstAttackChange = true;
      const transferNet = [0, 0, 0, 0];
      let handSteps = 0;
      let pengPlan, appliedPeng, oldPlan, planGame;
      const decisions = [],
        packages = [],
        activations = [];
      const handChanges = [],
        attackTransfers = [];
      const pengClaims = [];
      const ledger = kongMetrics ? kongLedger(stats) : null;
      function dispatch(action, verifySelection = false) {
        history.push({ hand: match.currentHandIndex, stage: match.currentHand.turnStage, action });
        if (history.length > 24) history.shift();
        if (++handSteps > stepLimit) throw Error('Hand action limit');
        steps++;
        const game = applyAction(match.currentHand, action);
        if (game === match.currentHand) throw Error('Reducer rejected action');
        if (attackEvaluation && pendingAttack.size) {
          const meldChange = game.players.some(
            (p, i) =>
              p.melds.length !== match.currentHand.players[i].melds.length ||
              p.melds.some((m, j) => m.type !== match.currentHand.players[i].melds[j]?.type),
          );
          for (const [seat, p] of pendingAttack) {
            if (meldChange || game.phase === 'ended') {
              increment(stats[seat], meldChange ? 'forecastMeldInterrupted' : 'forecastEnded');
              pendingAttack.delete(seat);
            } else if (action.type === 'DRAW_TILE' && game.currentPlayerIndex === seat) {
              const draw = game.selfDrawProvenance;
              if (draw?.source !== 'wall-head') {
                increment(stats[seat], 'forecastReplacement');
                pendingAttack.delete(seat);
                continue;
              }
              const tile = game.players[seat].hand.find((t) => t.id === draw.tileId);
              const index = faceIndex(tile);
              increment(stats[seat], 'forecastNatural');
              p.effective = p.row.effectiveFaces.some((f) => f.index === index);
              p.gain = p.row.improvement?.branches.find((b) => b.index === index && b.gain > 0);
              if (p.effective) increment(stats[seat], 'forecastEffective');
              if (p.gain) increment(stats[seat], 'improvementDrawn');
            }
          }
        }
        if (auditStep)
          auditStep(
            match.currentHandIndex,
            action,
            policyRandom.map((r) => r.state()),
            game.pendingScoringEvents,
            game.result,
          );
        if (verifySelection) {
          if (action.type === 'DISCARD_TILE' && game.lastDiscard?.tileId !== action.tileId)
            throw Error('Submitted discard differs from selection');
          if (action.type === 'SUBMIT_REACTION') {
            const submitted = game.reactionWindow?.responses.at(-1);
            if (
              submitted?.playerIndex !== action.playerIndex ||
              submitted.type !== action.responseType
            )
              throw Error('V1.2 submitted reaction differs from selection');
          } else if (action.type === 'DECLARE_AN_GANG') {
            const meld = game.players[action.playerIndex].melds.at(-1);
            const tile = meld?.tiles[0];
            const face = action.tileFace;
            if (
              meld?.type !== 'an-gang' ||
              tile?.category !== face.category ||
              (face.category === 'wind'
                ? tile.wind !== face.wind
                : tile.suit !== face.suit || tile.rank !== face.rank)
            )
              throw Error('V1.2 applied an-gang differs from selection');
          } else if (action.type === 'DECLARE_BU_GANG') {
            const w = game.reactionWindow;
            if (
              w?.source !== 'bu-gang' ||
              w.intent.declarerPlayerIndex !== action.playerIndex ||
              w.intent.targetMeldId !== action.meldId
            )
              throw Error('V1.2 submitted bu-gang differs from selection');
          } else if (
            action.type === 'SUBMIT_DI_HU_DECISION' &&
            action.decision === 'declare' &&
            !game.diHuDeclarations?.declarations.some((d) => d.playerIndex === action.playerIndex)
          ) {
            throw Error('V1.2 declaration missing after submission');
          }
        }
        if (mouthMetrics && game.threeMouthState !== match.currentHand.threeMouthState)
          game.threeMouthState.forEach((m, i) => {
            const prev = match.currentHand.threeMouthState[i];
            if (m.status === 'active' && prev?.status !== 'active')
              activations.push({
                payer: m.payerPlayerIndex,
                target: i,
                locked: prev?.lockedPayerPlayerIndex === m.payerPlayerIndex,
                tile: game.players[i].melds.at(-1)?.claimedTileId,
                step: handSteps,
              });
          });
        if (defenseMetrics) observeTransition(match.currentHand, game, stats);
        ledger?.dispatch(match.currentHand, game, action, specialLossKind);
        const payers = new Set();
        for (const event of game.pendingScoringEvents) {
          const special = specialLossKind(event, match.currentHand);
          if (fork?.attackDiagnostics)
            attackTransfers.push({
              type: event.type,
              source: event.source,
              special,
              trigger:
                event.threeMouthResolution?.triggerPlayerIndex ?? game.result?.triggerPlayerIndex,
              winner: event.winnerPlayerIndex ?? event.result?.winnerPlayerIndex,
              transfers: event.transfers,
            });
          if ((mouthMetrics || fork) && ['three-mouth', 'three-pure', 'global'].includes(special))
            packages.push({
              kind: special,
              payer: event.transfers[0].fromPlayerIndex,
              amount: event.transfers.reduce((n, t) => n + t.amount, 0),
              forced: event.threeMouthResolution?.triggerSource,
              trigger: event.threeMouthResolution?.triggerPlayerIndex,
            });
          if (evaluation) {
            const hu =
              event.type === 'hu-resolved'
                ? event
                : event.type === 'package-resolved'
                  ? event.result
                  : undefined;
            if (hu) {
              const winner = stats[hu.winnerPlayerIndex];
              const income = event.transfers
                .filter((t) => t.toPlayerIndex === hu.winnerPlayerIndex)
                .reduce((sum, t) => sum + t.amount, 0);
              winner.winIncome += income;
              if (attackEvaluation) {
                if (hu.evaluation.patterns.some((p) => p !== 'men-qing'))
                  increment(winner, 'bigWins');
                increment(
                  winner.specialIncome,
                  'source/' + (hu.drawSource ?? hu.source ?? hu.kind),
                  income,
                );
                if (['three-pure', 'global', 'three-mouth'].includes(special))
                  for (const payer of new Set(event.transfers.map((t) => t.fromPlayerIndex)))
                    increment(stats[payer].specialCount, 'paid/' + special);
              }
              const { patterns, structure } = hu.evaluation;
              for (const p of patterns) increment(winner.patternIncome, p, income);
              if (structure?.type === 'standard' && !patterns.length) {
                increment(winner.patterns, 'plain');
                increment(winner.patternIncome, 'plain', income);
              }
              if (special) increment(winner.specialCount, special);
            }
          }
          for (const t of event.transfers) {
            transferNet[t.fromPlayerIndex] -= t.amount;
            transferNet[t.toPlayerIndex] += t.amount;
            const payer = stats[t.fromPlayerIndex];
            if (event.type === 'hu-resolved' && event.source === 'discard') {
              const discarder = game.result?.triggerPlayerIndex ?? game.result?.payerPlayerIndex;
              payers.add(discarder);
              if (discarder === t.fromPlayerIndex) payer.discardLoss += t.amount;
            }
            if (event.source === 'rob-bu-gang') payer.robLoss += t.amount;
            if (
              attackEvaluation &&
              event.type !== 'hu-resolved' &&
              event.type !== 'package-resolved'
            ) {
              increment(payer, 'otherRealTimeNet', -t.amount);
              increment(stats[t.toPlayerIndex], 'otherRealTimeNet', t.amount);
            }
            if (
              attackEvaluation &&
              !special &&
              event.type === 'hu-resolved' &&
              event.source === 'discard'
            )
              increment(payer, 'ordinaryDiscardPaid', t.amount);
            if (special) {
              increment(payer.specialLoss, special, t.amount);
              if (evaluation) increment(stats[t.toPlayerIndex].specialIncome, special, t.amount);
            }
          }
        }
        for (const seat of payers) stats[seat].discharges++;
        match = settlePendingScoringEvents({ ...match, currentHand: game });
      }
      if (fork && !fork.wholeHand) dispatch({ type: 'DISCARD_TILE', tileId: fork.tile }, true);
      else dispatch({ type: 'START_GAME' });
      while (match.currentHand.phase !== 'ended') {
        const game = match.currentHand,
          seat = game.currentPlayerIndex;
        switch (game.turnStage) {
          case 'waiting-for-draw':
            if (attackEvaluation) naturalDraws[seat]++;
            dispatch({ type: 'DRAW_TILE' });
            break;
          case 'waiting-for-reaction': {
            const w = game.reactionWindow;
            if (w.status === 'awaiting-resolution') {
              dispatch({ type: 'RESOLVE_REACTION_WINDOW' });
              if (evaluation && pengClaims.length) {
                appliedPeng = recordPengResolution(game, match.currentHand, w, pengClaims, stats);
                pengClaims.length = 0;
                if (
                  appliedPeng &&
                  policies[appliedPeng.seat].peng &&
                  pengPlan?.playerIndex !== appliedPeng.seat
                ) {
                  diagnostic = { hand: match.currentHandIndex, seat: appliedPeng.seat, pengPlan };
                  throw Error('Accepted nonterminal peng has no matching discard plan');
                }
              }
              if (
                match.currentHand.turnStage !== 'waiting-for-discard' ||
                match.currentHand.currentPlayerIndex !== pengPlan?.playerIndex
              )
                pengPlan = undefined;
              break;
            }
            for (const r of w.responderOrder) {
              const time = performance.now();
              const kongPolicy = usesKongs(policies[r.playerIndex]);
              const { action, analysis, plan } = kongPolicy
                ? turnsBySeat[r.playerIndex].reaction(
                    match.currentHand,
                    r.playerIndex,
                    policyRandom[r.playerIndex],
                    debug || (evaluation && !attackEvaluation),
                  )
                : decideReactionTurn(
                    game,
                    policies[r.playerIndex],
                    r.playerIndex,
                    policyRandom[r.playerIndex],
                    debug || (evaluation && !attackEvaluation),
                  );
              if (plan) {
                auditPlan?.('generated', match.currentHandIndex, handSteps, plan);
                pengPlan = plan;
                oldPlan = analysis?.defense;
                planGame = match.currentHand;
              }
              sampleTime(stats[r.playerIndex], performance.now() - time);
              if (ledger)
                reactionMetrics(
                  game,
                  w.availableReactions.find((a) => a.playerIndex === r.playerIndex).responseTypes,
                  action,
                  stats[r.playerIndex],
                );
              if (evaluation) {
                const claim = pengOpportunity(
                  game,
                  w,
                  r.playerIndex,
                  action.responseType,
                  analysis,
                  stats[r.playerIndex],
                );
                if (claim) pengClaims.push(claim);
              }
              if (debug && analysis && onTrace)
                onTrace({
                  seed,
                  hand: match.currentHandIndex,
                  step: handSteps,
                  seat: r.playerIndex,
                  action,
                  analysis,
                });
              dispatch(action, kongPolicy);
            }
            break;
          }
          case 'waiting-for-di-hu-decision': {
            const s = game.pendingAction.playerIndex,
              time = performance.now();
            const kongPolicy = usesKongs(policies[s]);
            const { action } = kongPolicy
              ? (kongTurns.get(policies[s]).diHu ?? decideV12DiHu)(game, s)
              : decideBot(policies[s], { type: 'di-hu', playerIndex: s }, policyRandom[s]);
            if (kongPolicy && debug && onTrace)
              onTrace({ seed, hand: match.currentHandIndex, step: handSteps, seat: s, action });
            sampleTime(stats[s], performance.now() - time);
            if (action.decision === 'declare') stats[s].diHu++;
            if (ledger) diHuMetrics(stats[s], action);
            dispatch(action, kongPolicy);
            break;
          }
          case 'waiting-for-discard': {
            const time = performance.now();
            const kongPolicy = usesKongs(policies[seat]);
            const { action, analysis, fallback, attack } = kongPolicy
              ? turnsBySeat[seat].discard(game, policyRandom[seat], debug, pengPlan)
              : decideDiscardTurn(game, policies[seat], policyRandom[seat], debug, pengPlan);
            const expectedPlan = pengPlan;
            if (expectedPlan)
              auditPlan?.('applied', match.currentHandIndex, handSteps, expectedPlan);
            pengPlan = undefined;
            const elapsed = performance.now() - time;
            sampleTime(stats[seat], elapsed);
            if (discardLatency)
              increment((stats[seat].discardLatencyUs ??= {}), Math.ceil(elapsed * 1000));
            if (fallback) {
              stats[seat].fallbacks++;
              fallbackEvents.push({
                hand: match.currentHandIndex,
                seat,
                step: handSteps,
                error: fallback,
              });
              if (evaluation) {
                diagnostic = {
                  hand: match.currentHandIndex,
                  seat,
                  step: handSteps,
                  action,
                  expectedPlan,
                };
                throw Error(`AI fallback: ${fallback}`);
              }
            }
            if (
              ((evaluation && appliedPeng) || kongPolicy) &&
              expectedPlan &&
              (action.type !== 'DISCARD_TILE' || action.tileId !== expectedPlan.tileId)
            ) {
              diagnostic = {
                hand: match.currentHandIndex,
                seat,
                step: handSteps,
                action,
                expectedPlan,
              };
              throw Error('Post-peng discard plan mismatch');
            }
            if (
              onAttackChange &&
              (firstAttackChange || eachAttackChange) &&
              attack &&
              attack.baseline !== attack.report.chosen
            ) {
              firstAttackChange = false;
              onAttackChange({
                seed,
                seats,
                seat,
                hand: match.currentHandIndex,
                step: handSteps,
                match,
                random: policyRandom.map((r) => r.state()),
                attack,
                priorNet: [...transferNet],
              });
            }
            if (attackProbe && action.type === 'DISCARD_TILE')
              attackProbe(
                game,
                action.tileId,
                expectedPlan,
                match.currentHandIndex,
                handSteps,
                attack,
              );
            if (debug && onTrace)
              onTrace({
                seed,
                hand: match.currentHandIndex,
                step: handSteps,
                seat,
                action,
                analysis,
              });
            if (ledger) {
              const keys = discardMetrics(game, seat, action, stats[seat], seats);
              if (action.type === 'DECLARE_BU_GANG') ledger.upgrade(keys, seat);
            }
            if (mouthMetrics && action.type === 'DISCARD_TILE') {
              const d = classifyMouth(
                game,
                seat,
                seats[seat],
                expectedPlan ? oldPlan : undefined,
                expectedPlan ? planGame : undefined,
                action.tileId,
              );
              if (d) {
                d.step = handSteps + 1;
                decisions.push(d);
                if (d.next !== d.old && seats[seat] === 'AI_V1_3_1') {
                  const b = simulate({
                    seed,
                    seats,
                    evaluation: true,
                    stepLimit,
                    fork: { match, random: policyRandom.map((r) => r.state()), tile: d.old },
                  });
                  if (b.error || b.fallbackEvents.length)
                    throw Error('Counterfactual failed: ' + b.error);
                  d.control = {
                    ...b.outcome,
                    net: b.outcome.net.map((n, i) => n + transferNet[i]),
                  };
                }
              }
            }
            dispatch(action, kongPolicy);
            if (action.type === 'DISCARD_TILE') {
              if (defenseMetrics) {
                const c = observeDiscard(
                  game,
                  match.currentHand,
                  seat,
                  seats[seat],
                  expectedPlan,
                  oldPlan,
                  action,
                  match.currentHandIndex,
                  handSteps,
                  stats,
                );
                if (c) handChanges.push(c);
              }
              // Measure the actual chosen shape, also for the historical policy.
              const o = createAiObservation(match.currentHand, seat);
              const shape = standingShape(o),
                s = stats[seat];
              if (shape.legalUnknown)
                for (const d of decisions) if (d.seat === seat) d.ready = true;
              if (appliedPeng) {
                pengMetrics(s, 'actualShanten', shape.shanten - appliedPeng.shape.shanten);
                pengMetrics(
                  s,
                  'actualEffective',
                  shape.effectiveTileCount - appliedPeng.shape.effectiveTileCount,
                );
                if (expectedPlan) pengMetrics(s, 'plan', 'matched');
              }
              turns[seat]++;
              increment(s.stages, shape.shanten);
              increment(s.effectiveByStage, shape.shanten, shape.effectiveTileCount);
              if (attackEvaluation) {
                const p = pendingAttack.get(seat);
                if (p?.effective && shape.legalUnknown) increment(s, 'forecastConverted');
                if (p?.gain && shape.shanten === 1 && shape.effectiveTileCount > p.gain.unchanged)
                  increment(s, 'improvementExecuted');
                pendingAttack.delete(seat);
                if (attack) {
                  increment(s, 'attackScreened');
                  increment(s.attackDetails, attack.report.reason ?? 'complete');
                  if (attack.report.reason?.startsWith('offense-')) {
                    const stage = shape.legalUnknown
                      ? 'live'
                      : shape.shanten === 1
                        ? 'one'
                        : attack.report.reason === 'offense-D' && shape.shanten === 2
                          ? 'two'
                          : attack.report.reason === 'offense-D' && shape.shanten === 3
                            ? 'three'
                            : 'other';
                    increment(s.attackDetails, 'eligible/' + stage);
                    if (action.tileId !== attack.baseline)
                      increment(s.attackDetails, 'changed/' + stage);
                  }
                  const row = attack.report.candidates?.find((c) => c.tileId === action.tileId);
                  if (row) {
                    if (match.currentHand.phase === 'ended') increment(s, 'forecastEnded');
                    else pendingAttack.set(seat, { row });
                    increment(s, 'forecastCount');
                    increment(s, 'forecastC', row.C);
                  }
                  if (action.tileId !== attack.baseline) increment(s, 'attackChanged');
                }
              }
              if (attackEvaluation && !legal[seat]) {
                if (shape.shanten === 1 && firstOneAway[seat] === null) {
                  firstOneAway[seat] = naturalDraws[seat];
                  increment(s, 'oneAwayHands');
                }
                if (shape.legalUnknown) {
                  increment(s, 'firstLegalUnknown', shape.legalUnknown);
                  if (firstOneAway[seat] !== null) {
                    increment(s, 'oneToLegalHands');
                    increment(s, 'oneToLegalDraws', naturalDraws[seat] - firstOneAway[seat]);
                  }
                }
              }
              if (shape.shanten === 0 && !first[seat]) {
                first[seat] = true;
                s.structReady++;
                s.structTurn += turns[seat];
                s.firstEffective += shape.effectiveTileCount;
              }
              if (shape.legalUnknown > 0 && !legal[seat]) {
                legal[seat] = true;
                s.legalReady++;
                s.legalTurn += turns[seat];
              }
            }
            appliedPeng = undefined;
            break;
          }
          default:
            throw Error('Unknown stage ' + game.turnStage);
        }
      }
      const end = match.currentHand,
        result = end.result;
      if (result.type === 'draw') {
        for (let i = 0; i < 4; i++) {
          const s = stats[i];
          s.draws++;
          const shape = standingShape(createAiObservation(end, i));
          if (shape.shanten === 0) s.drawReady++;
          if (shape.legalUnknown > 0) s.drawLegal++;
        }
      } else {
        const winners =
          result.type === 'package'
            ? [{ playerIndex: result.winnerPlayerIndex, evaluation: result.evaluation }]
            : result.source === 'self-draw'
              ? [result.winner]
              : result.winners;
        for (const w of winners) {
          const s = stats[w.playerIndex];
          s.wins++;
          if (result.source === 'self-draw') s.selfDraw++;
          if (result.source === 'discard') s.discardWins++;
          for (const p of w.evaluation.patterns) increment(s.patterns, p);
        }
      }
      match = completeCurrentHand(match);
      for (let i = 0; i < 4; i++) {
        const s = stats[i],
          net = match.cumulativeScores[i] - beforeScores[i];
        s.net += net;
        s.netSquares += net * net;
        s.hands++;
        for (const m of end.players[i].melds) {
          if (m.type === 'peng' || m.type === 'bu-gang') s.peng++;
          if (m.type === 'ming-gang') s.mingGang++;
          if (m.type === 'an-gang') s.anGang++;
          if (m.type === 'bu-gang') s.buGang++;
        }
        if (net !== transferNet[i] || s.net !== match.cumulativeScores[i] - initial[i])
          throw Error('Score mismatch');
      }
      handAudit?.end(end, transferNet);
      if (mouthMetrics || fork) {
        const outcome = {
          net: transferNet,
          winners:
            result.type === 'draw'
              ? []
              : result.type === 'package'
                ? [{ seat: result.winnerPlayerIndex, patterns: result.evaluation.patterns }]
                : (result.source === 'self-draw' ? [result.winner] : result.winners).map((w) => ({
                    seat: w.playerIndex,
                    patterns: w.evaluation.patterns,
                  })),
          source: result.source ?? result.type,
          packages,
          income: stats.map((s, i) => s.winIncome - (handRecords.at(-1)?.cumIncome[i] ?? 0)),
        };
        if (fork)
          return { outcome, fallbackEvents, ...(fork.attackDiagnostics && { attackTransfers }) };
        handRecords.push({
          outcome,
          decisions,
          activations,
          cumIncome: stats.map((s) => s.winIncome),
        });
      }
      if (defenseMetrics) {
        finishChanges(handChanges, result, transferNet, stats);
        changes.push(...handChanges);
      }
      ledger?.finish();
      if (pairSeats) pairedHands.push(pairSeats.map((i) => transferNet[i]));
      if (stats.reduce((s, x) => s + x.net, 0) !== 0) throw Error('Score conservation');
      if (firstHandOnly) break;
      if (match.status !== 'completed') match = prepareNextHand(match);
    }
    return {
      seed,
      seats,
      versions: policies.map((s) => s.version),
      hands: match.completedHands.length,
      stats,
      steps,
      ms: performance.now() - startTime,
      fallbackEvents,
      ...(evaluation && { dealerIndex, wallSeeds }),
      ...(defenseMetrics && { changes }),
      ...(mouthMetrics && { handRecords }),
      ...(pairSeats && { pairSeats, pairedHands }),
    };
  } catch (error) {
    return {
      seed,
      seats,
      versions: policies.map((s) => s.version),
      error: String(error.stack ?? error),
      ...(evaluation && {
        diagnostic,
        dealerIndex,
        wallSeeds,
        illegal:
          /Reducer rejected action|Illegal AI discard|Planned peng discard is illegal|Illegal di-hu/.test(
            String(error),
          ),
      }),
      state: match,
      history,
      steps,
      fallbackEvents,
    };
  }
}
