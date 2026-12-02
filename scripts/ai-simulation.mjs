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
} from '@nanjing-mahjong/game-core';
import { legacyDiscard } from '../packages/game-core/dist/ai/legacy.js';
import { chooseDiscard as v1 } from '../packages/game-core/dist/ai/discard-v1.js';
import { standingShape } from '../packages/game-core/dist/ai/discard.js';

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

export function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let z = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    z ^= z + Math.imul(z ^ (z >>> 7), 61 | z);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}
export function assignment(candidate, baseline, index, rotate) {
  return Array.from({ length: 4 }, (_, s) =>
    s === (rotate ? index % 4 : 0) ? candidate : baseline,
  );
}
const increment = (map, k, n = 1) => {
  map[k] = (map[k] ?? 0) + n;
};
function counters() {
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
export function simulate({ seed, seats, stepLimit = 3000, handLimit = 512, debug, onTrace }) {
  const policies = seats.map((name) => {
    const p = strategies.get(name);
    if (!p) throw Error('Unknown AI ' + name);
    return p;
  });
  const random = rng(seed),
    policyRandom = seats.map((_, i) => rng(seed ^ (0x172bd + i)));
  let match = createMatch({ ruleSetId: 'nanjing-open', dealerIndex: Math.floor(random() * 4) });
  const stats = seats.map(counters),
    history = [],
    fallbackEvents = [];
  let steps = 0;
  const initial = [...match.cumulativeScores];
  const startTime = performance.now();
  try {
    while (match.status !== 'completed') {
      if (match.currentHandIndex >= handLimit) throw Error('Match hand limit');
      const wall = [...match.currentHand.wall];
      const wallSeed = Math.floor(random() * 4294967296),
        shuffle = rng(wallSeed);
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
      const beforeScores = match.cumulativeScores,
        turns = [0, 0, 0, 0],
        first = [false, false, false, false],
        legal = [...first];
      const transferNet = [0, 0, 0, 0];
      let handSteps = 0;
      function dispatch(action) {
        history.push({ hand: match.currentHandIndex, stage: match.currentHand.turnStage, action });
        if (history.length > 24) history.shift();
        if (++handSteps > stepLimit) throw Error('Hand action limit');
        steps++;
        const game = applyAction(match.currentHand, action);
        if (game === match.currentHand) throw Error('Reducer rejected action');
        const payers = new Set();
        for (const event of game.pendingScoringEvents) {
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
            const special = specialLossKind(event, match.currentHand);
            if (special) increment(payer.specialLoss, special, t.amount);
          }
        }
        for (const seat of payers) stats[seat].discharges++;
        match = settlePendingScoringEvents({ ...match, currentHand: game });
      }
      dispatch({ type: 'START_GAME' });
      while (match.currentHand.phase !== 'ended') {
        const game = match.currentHand,
          seat = game.currentPlayerIndex;
        switch (game.turnStage) {
          case 'waiting-for-draw':
            dispatch({ type: 'DRAW_TILE' });
            break;
          case 'waiting-for-reaction': {
            const w = game.reactionWindow;
            if (w.status === 'awaiting-resolution') {
              dispatch({ type: 'RESOLVE_REACTION_WINDOW' });
              break;
            }
            for (const r of w.responderOrder) {
              const options = w.availableReactions.find((a) => a.playerIndex === r.playerIndex);
              const time = performance.now();
              const { action } = decideBot(
                policies[r.playerIndex],
                { type: 'reaction', playerIndex: r.playerIndex, responses: options.responseTypes },
                policyRandom[r.playerIndex],
              );
              sampleTime(stats[r.playerIndex], performance.now() - time);
              dispatch(action);
            }
            break;
          }
          case 'waiting-for-di-hu-decision': {
            const s = game.pendingAction.playerIndex,
              time = performance.now();
            const { action } = decideBot(
              policies[s],
              { type: 'di-hu', playerIndex: s },
              policyRandom[s],
            );
            sampleTime(stats[s], performance.now() - time);
            if (action.decision === 'declare') stats[s].diHu++;
            dispatch(action);
            break;
          }
          case 'waiting-for-discard': {
            const time = performance.now();
            const { action, analysis, fallback } = decideDiscardTurn(
              game,
              policies[seat],
              policyRandom[seat],
              debug,
            );
            sampleTime(stats[seat], performance.now() - time);
            if (fallback) {
              stats[seat].fallbacks++;
              fallbackEvents.push({
                hand: match.currentHandIndex,
                seat,
                step: handSteps,
                error: fallback,
              });
            }
            if (debug && onTrace)
              onTrace({
                seed,
                hand: match.currentHandIndex,
                step: handSteps,
                seat,
                action,
                analysis,
              });
            dispatch(action);
            if (action.type === 'DISCARD_TILE') {
              // Measure the actual chosen shape, also for the historical policy.
              const o = createAiObservation(match.currentHand, seat);
              const shape = standingShape(o),
                s = stats[seat];
              turns[seat]++;
              increment(s.stages, shape.shanten);
              increment(s.effectiveByStage, shape.shanten, shape.effectiveTileCount);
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
      if (stats.reduce((s, x) => s + x.net, 0) !== 0) throw Error('Score conservation');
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
    };
  } catch (error) {
    return {
      seed,
      seats,
      versions: policies.map((s) => s.version),
      error: String(error.stack ?? error),
      state: match,
      history,
      steps,
      fallbackEvents,
    };
  }
}
