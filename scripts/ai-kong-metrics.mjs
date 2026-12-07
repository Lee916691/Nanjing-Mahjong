import {
  createAiObservation,
  getAvailableAnGangs,
  getAvailableBuGangs,
} from '@nanjing-mahjong/game-core';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';
import { standingShape } from '../packages/game-core/dist/ai/discard.js';

const kongTypes = { 'ming-gang-created': 'ming', 'an-gang-created': 'an', 'bu-gang-created': 'bu' };
const add = (s, key, n = 1) => {
  s.kongDetails[key] = (s.kongDetails[key] ?? 0) + n;
};
const reported = (game, seat) =>
  game.diHuDeclarations?.declarations.some((d) => d.playerIndex === seat);
const menQing = (game, seat) => game.players[seat].melds.every((m) => m.type !== 'peng');
const income = (event, seat) =>
  event.transfers.reduce((sum, t) => sum + (t.toPlayerIndex === seat ? t.amount : 0), 0);

export function reactionMetrics(game, legal, action, stats) {
  if (legal.includes('ming-gang')) {
    add(stats, 'ming/opportunity');
    add(stats, `ming/choice/${action.responseType}`);
    if (legal.includes('hu')) add(stats, `ming/withHu/${action.responseType}`);
  }
  if (reported(game, action.playerIndex) && action.responseType === 'peng')
    throw Error('Illegal di-hu peng');
}

export function diHuMetrics(stats, action) {
  add(stats, 'diHu/opportunity');
  add(stats, `diHu/${action.decision}`);
}

export function discardMetrics(game, seat, action, stats, seats) {
  if (reported(game, seat)) {
    if (action.type === 'DECLARE_BU_GANG') throw Error('Illegal di-hu bu-gang');
    if (action.type === 'DISCARD_TILE') {
      if (action.tileId !== game.selfDrawProvenance?.tileId)
        throw Error('Illegal di-hu must discard drawn tile');
      add(stats, 'diHu/drawDiscard');
    }
  }
  if (!game.wall.length) return;
  const p = game.players[seat];
  const counts = new Map();
  for (const t of p.hand) counts.set(faceIndex(t), (counts.get(faceIndex(t)) ?? 0) + 1);
  const concealed = [...counts.values()].some((n) => n === 4)
    ? getAvailableAnGangs(game, seat)
    : [];
  const upgrades = p.melds.some((m) => m.type === 'peng') ? getAvailableBuGangs(game, seat) : [];
  if (concealed.length) {
    add(stats, 'an/window');
    add(stats, 'an/opportunity', concealed.length);
    if (action.type === 'DECLARE_AN_GANG') {
      add(stats, 'an/selected');
    }
  }
  if (!upgrades.length) return;
  add(stats, 'bu/window');
  const o = createAiObservation(game, seat);
  const other = seats
    .filter((_, i) => i !== seat)
    .sort()
    .join('+');
  let selected;
  for (const { targetMeldId, tileFace: face } of upgrades) {
    const k = faceIndex(face);
    const group =
      face.category === 'wind'
        ? 'wind'
        : face.rank === 1 || face.rank === 9
          ? 'terminal'
          : 'middle';
    const rank = face.rank;
    const live =
      face.category === 'wind'
        ? 0
        : [
            [-2, -1],
            [-1, 1],
            [1, 2],
          ].filter((pair) =>
            pair.every((d) => rank + d >= 1 && rank + d <= 9 && o.knownCounts[k + d] < 4),
          ).length;
    const wall =
      o.wallCount <= 12
        ? '1-12'
        : o.wallCount <= 20
          ? '13-20'
          : o.wallCount <= 40
            ? '21-40'
            : '41+';
    const keys = [
      'bu',
      `bu/wall/${wall}`,
      `bu/face/${group}`,
      `bu/live/${live}`,
      `bu/seat/${seat}`,
      `bu/opponents/${other}`,
      `bu/risk/${wall}/${group}/${live ? 'live' : 'dead'}`,
    ];
    for (const key of keys) add(stats, `${key}/opportunity`);
    if (action.type === 'DECLARE_BU_GANG' && action.meldId === targetMeldId) {
      for (const key of keys) add(stats, `${key}/selected`);
      selected = keys;
    }
  }
  return selected;
}

export function kongLedger(stats) {
  const took = stats.map(() => new Set());
  const restored = stats.map(() => false);
  const tails = stats.map(() => null);
  const pay = (key, event) => {
    for (const t of event.transfers) {
      add(stats[t.toPlayerIndex], `ledger/${key}/in`, t.amount);
      add(stats[t.fromPlayerIndex], `ledger/${key}/out`, t.amount);
    }
  };
  let pendingUpgrade;
  return {
    upgrade(keys, seat) {
      pendingUpgrade = { keys, seat };
    },
    dispatch(before, after, action, kindFor) {
      if (action.type === 'DISCARD_TILE' || action.type === 'DRAW_TILE')
        tails[before.currentPlayerIndex] = null;
      const events = after.pendingScoringEvents;
      const newKong = events.find((e) => kongTypes[e.type]);
      if (newKong) {
        const kind = kongTypes[newKong.type];
        const seat = newKong.receiverPlayerIndex ?? newKong.playerIndex;
        const s = stats[seat];
        took[seat].add(kind);
        add(s, `${kind}/applied`);
        if (reported(before, seat)) add(s, `diHu/kong/${kind}`);
        const flowers = after.players[seat].flowers.length - before.players[seat].flowers.length;
        add(s, `${kind}/tailFlowers/${flowers}`);
        const provenance = after.selfDrawProvenance;
        if (provenance?.playerIndex === seat) {
          const tile = after.players[seat].hand.find((t) => t.id === provenance.tileId);
          if (tile) {
            const o = createAiObservation(after, seat);
            const beforeDraw = { ...o, hand: o.hand.filter((t) => t.id !== tile.id) };
            const shape = standingShape(beforeDraw);
            const useful = standingShape(o).shanten < shape.shanten;
            if (kind === 'an' && before.selfDrawProvenance?.playerIndex === seat) {
              const prior = createAiObservation(before, seat);
              const original = standingShape({
                ...prior,
                hand: prior.hand.filter((t) => t.id !== before.selfDrawProvenance.tileId),
              });
              if (
                original.structuralWaits.length &&
                original.structuralWaits.join(',') === shape.structuralWaits.join(',')
              )
                add(s, 'an/sameWait');
            }
            add(
              s,
              `${kind}/tailOutcome/${useful ? 'structural-improvement' : 'no-structural-improvement'}`,
            );
          }
          tails[seat] = kind;
        } else {
          tails[seat] = null;
          add(
            s,
            `${kind}/tailOutcome/${after.result?.type === 'draw' ? 'exhausted' : 'terminal-no-draw'}`,
          );
        }
        if (kind === 'bu' && !menQing(before, seat) && menQing(after, seat)) {
          restored[seat] = true;
          add(s, 'bu/restored');
        }
      }
      if (
        pendingUpgrade &&
        action.type === 'RESOLVE_REACTION_WINDOW' &&
        before.reactionWindow?.source === 'bu-gang'
      ) {
        const { keys, seat } = pendingUpgrade;
        const rob = events.some((e) => e.source === 'rob-bu-gang');
        const outcome = rob
          ? 'robbed'
          : newKong?.type === 'bu-gang-created'
            ? 'success'
            : 'cancelled';
        for (const key of keys ?? ['bu']) add(stats[seat], `${key}/${outcome}`);
        pendingUpgrade = undefined;
      }
      for (const e of events) {
        if (kongTypes[e.type]) {
          pay(kongTypes[e.type], e);
          continue;
        }
        const sIndex = e.winnerPlayerIndex ?? e.result?.winnerPlayerIndex;
        const kind = kindFor(e, before);
        if (e.type === 'flower-kong-created' && newKong) {
          pay('tail-flower-kong', e);
          continue;
        }
        if (sIndex === undefined) continue;
        const s = stats[sIndex];
        const evaluation = e.evaluation ?? e.result?.evaluation;
        const labels = evaluation.patterns;
        const amount = income(e, sIndex);
        const ownTail = tails[sIndex];
        if (e.source === 'rob-bu-gang') pay('rob', e);
        else if (kind === 'gang-package') pay('gang-package', e);
        else if (labels.includes('gang-kai')) pay('gang-kai', e);
        else if (e.type === 'package-resolved' && newKong) pay('fourth-kong-package', e);
        if (ownTail && e.source === 'self-draw') {
          add(s, `${ownTail}/tailWin`);
          add(s, `${ownTail}/tailWinIncome`, amount);
          if (labels.includes('gang-kai')) {
            add(s, `${ownTail}/gangKai`);
            add(s, `${ownTail}/gangKaiIncome`, amount);
          }
        }
        for (const k of took[sIndex]) {
          add(s, `${k}/winningHands`);
          add(s, `${k}/winningIncome`, amount);
          if (labels.includes('men-qing')) add(s, `${k}/menQingWins`);
        }
        if (restored[sIndex] && labels.includes('men-qing')) {
          add(s, 'bu/restoredMenQingWins');
          add(s, 'bu/restoredMenQingIncome', amount);
        }
        const soft = (evaluation.softFlowerItems ?? [])
          .filter((x) => x.kind === 'concealed-kong' || x.kind === 'exposed-kong')
          .reduce((n, x) => n + x.count, 0);
        if (soft) {
          add(s, 'linked/softKongWins');
          add(s, 'linked/softKongFlowers', soft);
          add(s, 'linked/softKongWinIncome', amount);
          if (labels.includes('men-qing')) add(s, 'linked/softKongMenQingIncome', amount);
        }
        if (reported(before, sIndex)) {
          add(s, 'diHu/wins');
          add(s, 'diHu/winIncome', amount);
        }
      }
    },
    finish() {
      took.forEach((ks, i) => {
        for (const k of ks) add(stats[i], `${k}/hands`);
      });
    },
  };
}
