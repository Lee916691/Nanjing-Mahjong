// Synthetic four-seat positions, not saved games. Only the referee sees the constructed wall.
import assert from 'node:assert/strict';
import {
  applyAction,
  createAiObservation,
  createGame,
  getAvailableSelfDrawHu,
  getRoomBot,
} from '@nanjing-mahjong/game-core';
import { offenseDiscard } from '../packages/game-core/dist/ai/offense.js';
import { publicMouth } from '../packages/game-core/dist/ai/peng.js';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';
import { rng } from './ai-simulation.mjs';

const discard = (tileId) => ({ type: 'DISCARD_TILE', tileId });
const draw = { type: 'DRAW_TILE' };
function play(game, action) {
  const next = applyAction(game, action);
  assert.notEqual(next, game, `Referee rejected ${action.type}`);
  return next;
}
function resolve(game, responseType = 'pass') {
  for (const { playerIndex } of game.reactionWindow.responderOrder) {
    game = play(game, {
      type: 'SUBMIT_REACTION',
      playerIndex,
      responseType: playerIndex === 0 ? responseType : 'pass',
    });
  }
  return play(game, { type: 'RESOLVE_REACTION_WINDOW' });
}

// Seat 0 is the beneficiary. The first two pungs came from seats 1 and 2;
// assigning all three to seat 1 instead is the locked-payer control.
function position({ source, shape, face, locked, blocked, exhausted }) {
  const g = createGame({ ruleSetId: 'nanjing-open' });
  const pool = new Map(g.wall.map((t) => [t.id, t]));
  const take = (id) => {
    const tile = pool.get(id);
    assert.ok(tile, `Missing ${id}`);
    pool.delete(id);
    return tile;
  };
  const own = g.players[0];
  const replay = shape === undefined;
  const melds = (replay ? [8, 4] : [8, 4, 6]).map((rank, i) => {
    const tiles = [1, 2, 3].map((copy) => take(`tong-${rank}-${copy}`));
    const fromPlayerIndex = locked ? 1 : i + 1,
      id = `meld-${i + 1}`;
    g.players[fromPlayerIndex].discardPile.push({ tile: tiles[2], claimedByMeldId: id });
    return { type: 'peng', id, tiles, claimedTileId: tiles[2].id, fromPlayerIndex };
  });
  own.melds = melds;
  g.threeMouthState[0] = publicMouth({ melds, playerIndex: 0 });
  own.passHu = !!blocked;
  // w denotes six wan in the documented comparison hands.
  const ranks = shape ?? '112366';
  own.hand = [...ranks].map((r, i) =>
    take(r === 'w' ? 'wan-6-1' : `tong-${r}-${ranks.slice(0, i).split(r).length}`),
  );
  if (replay) own.hand.push(take('wan-5-1'));
  const flowers = [...pool.values()].filter((t) => t.category === 'flower').map((t) => take(t.id));
  own.flowers = flowers.splice(0, 4);
  for (const [i, n] of [
    [1, 3],
    [2, 3],
    [3, 4],
  ])
    g.players[i].flowers = flowers.splice(0, n);
  const top = [];
  if (replay) {
    g.players[1].discardPile.push({ tile: take('tong-1-3') });
    for (const id of ['wind-east-1', 'wind-west-1', 'wind-north-1', 'wan-6-1']) top.push(take(id));
  }
  if (exhausted)
    for (const copy of [3, 4]) g.players[2].discardPile.push({ tile: take(`tong-2-${copy}`) });
  const incoming = exhausted ? null : take(replay ? 'tong-6-3' : face + '-4');
  if (source === 0) top.push(incoming);
  const ordinary = [...pool.values()];
  // Distribute filler without exposing any of the three waits in the two-turn example.
  const reserve = replay ? ordinary.filter((t) => /^(tong-[14]|wan-6)-/.test(t.id)) : [];
  const rest = ordinary.filter((t) => !reserve.includes(t));
  const random = rng(26121300);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  for (const p of g.players.slice(1)) p.hand = rest.splice(0, 13);
  if (source !== 0 && incoming) g.players[source].hand.push(incoming);
  const wall = [
    ...top,
    ...reserve,
    ...rest.splice(0, (replay ? 38 : 34) - top.length - reserve.length - flowers.length),
    ...flowers,
  ];
  for (const [i, tile] of rest.entries()) g.players[i % 4].discardPile.push({ tile });
  const drawTurn = source === 0 || exhausted;
  const currentPlayerIndex = exhausted ? 0 : source;
  const game = {
    ...g,
    wall,
    phase: 'playing',
    currentPlayerIndex,
    nextMeldSequence: melds.length + 1,
    turnStage: drawTurn ? 'waiting-for-draw' : 'waiting-for-discard',
    pendingAction: {
      type: drawTurn ? 'draw' : 'discard',
      playerIndex: currentPlayerIndex,
      seat: g.players[currentPlayerIndex].seat,
    },
  };
  return { game, incoming };
}

export function replayTwoTurns(diagnose) {
  const { game, incoming } = position({ source: 3 });
  const turns = getRoomBot('1.4.2').turns,
    random = rng(26121300);
  const window = play(game, discard(incoming.id));
  const { action, plan } = turns.reaction(window, 0, random);
  assert.equal(action.responseType, 'peng');
  assert.deepEqual(plan, { playerIndex: 0, claimedTileId: incoming.id, tileId: 'wan-5-1' });
  let next = resolve(window, action.responseType);
  const planned = turns.discard(next, random, false, plan);
  assert.ok(!planned.fallback);
  assert.deepEqual(planned.action, discard(plan.tileId));
  const afterPeng = diagnose(next, plan.tileId, plan, planned.attack);
  next = resolve(play(next, planned.action));
  for (const [seat, wind] of [
    [1, 'east'],
    [2, 'west'],
    [3, 'north'],
  ]) {
    assert.equal(next.currentPlayerIndex, seat);
    next = play(next, draw);
    assert.equal(next.selfDrawProvenance.tileId, `wind-${wind}-1`);
    next = resolve(play(next, discard(next.selfDrawProvenance.tileId)));
  }
  next = play(next, draw);
  assert.equal(next.currentPlayerIndex, 0);
  assert.equal(next.selfDrawProvenance.tileId, 'wan-6-1');
  const o = createAiObservation(next);
  assert.deepEqual([o.wallCount, 20 - o.visibleFlowers], [34, 6]);
  assert.deepEqual(
    [18, 21, 5].map((i) => 4 - o.knownCounts[i]),
    [1, 1, 3],
  );
  const actual = turns.discard(next, random);
  assert.ok(!actual.fallback);
  assert.match(actual.action.tileId, /^tong-1-/);
  const afterDraw = diagnose(next, actual.action.tileId, undefined, actual.attack);
  assert.deepEqual(afterDraw.exclusions, ['three-melds']);
  const directC = offenseDiscard(o, [], 'C');
  assert.equal(directC, 'wan-6-1');
  play(next, actual.action);
  return { plan, afterPeng, afterDraw, directC };
}

function quote(params) {
  const { shape, face, source, locked, blocked, exhausted } = params;
  const { game, incoming } = position(params);
  const base = { shape, face, source, locked: !!locked };
  const unavailable = (reason) => ({ ...base, income: null, reason });
  if (exhausted) {
    assert.equal(createAiObservation(game, 0).knownCounts[faceIndex(game.players[0].hand[0])], 4);
    return unavailable('exhausted');
  }
  let next;
  if (source === 0) {
    next = play(game, draw);
    if (!getAvailableSelfDrawHu(next, 0)) return unavailable('no-self-draw');
    next = play(next, { type: 'DECLARE_SELF_DRAW_HU', playerIndex: 0 });
  } else {
    next = play(game, discard(incoming.id));
    const offers = next.reactionWindow.availableReactions.find(
      (r) => r.playerIndex === 0,
    ).responseTypes;
    if (blocked) {
      assert.deepEqual(offers, ['pass']);
      return unavailable('pass-hu');
    }
    assert.ok(offers.includes('hu'));
    next = resolve(next, 'hu');
  }
  const wins = next.pendingScoringEvents.filter((e) => e.type === 'hu-resolved');
  assert.equal(wins.length, 1);
  const [win] = wins;
  assert.equal(win.winnerPlayerIndex, 0);
  assert.equal(win.source, source === 0 ? 'self-draw' : 'discard');
  const payers = win.transfers.map((t) => t.fromPlayerIndex).sort();
  assert.deepEqual(payers, source === 0 ? [1, 2, 3] : [locked ? 1 : source]);
  assert.ok(win.transfers.every((t) => t.toPlayerIndex === 0 && t.amount > 0));
  return {
    ...base,
    payers,
    patterns: win.evaluation.patterns,
    structure: win.evaluation.structure.type,
    income: win.transfers.reduce((n, t) => n + t.amount, 0),
  };
}
export function quoteCases() {
  const list = [];
  for (const [shape, face, self, other] of [
    ['123w', 'wan-6', 135, 45],
    ['1123', 'tong-1', 360, 830],
    ['1123', 'tong-4', 360, 350],
    ['1223', 'tong-2', 360, 830],
    ['1239', 'tong-9', 360, 360],
    ['225w', 'tong-2', null, 830],
  ])
    for (const source of [0, 1, 2, 3]) {
      const row = quote({ shape, face, source });
      assert.equal(row.income, source === 0 ? self : other, `${shape} ${face} source ${source}`);
      list.push(row);
    }
  const special = { shape: '225w', face: 'tong-2' };
  for (const source of [1, 2, 3]) {
    const row = quote({ ...special, source, locked: true });
    assert.equal(row.income, source === 1 ? 600 : 300);
    list.push(row);
  }
  return [
    ...list,
    quote({ ...special, source: 2, blocked: true }),
    quote({ ...special, source: 2, exhausted: true }),
  ];
}
