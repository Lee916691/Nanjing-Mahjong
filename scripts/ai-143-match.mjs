import assert from 'node:assert/strict';
import { threePure } from '../packages/game-core/dist/meld.js';
import { attackExclusions } from '../packages/game-core/dist/ai/attack-turns.js';
import { loadV15 } from './ai-v15-register.mjs';
import { assignment, registerV15, rng, simulate } from './ai-simulation.mjs';

export const candidate = registerV15('M', await loadV15('M'));
const baseline = 'AI_V1_4_2';
const indices = [0, 1, 2, 3];

function layout(group, rotation) {
  return group === 'A'
    ? assignment(candidate, baseline, rotation, true)
    : assignment(baseline, candidate, rotation, true);
}

// The table state is determined by the shuffled hand, dealer and actions, never by version labels.
// Share deterministic decisions along matching paths only within one seed. Each reducer runs afresh.
function child(node, key) {
  if (!node) return;
  node.children ??= new Map();
  if (!node.children.has(key)) node.children.set(key, {});
  return node.children.get(key);
}
function noRandom() {
  throw Error('Unexpected policy RNG consumption');
}

export function verifyTrace(actual, control, changes) {
  const first = actual.findIndex((action, i) => action !== control[i]);
  if (!changes.length) {
    assert.equal(first, -1);
    assert.equal(actual.length, control.length);
    return;
  }
  const change = changes[0];
  assert.equal(first, change.step);
  assert.deepEqual(JSON.parse(actual[first]), { type: 'DISCARD_TILE', tileId: change.chosen });
  assert.deepEqual(JSON.parse(control[first]), { type: 'DISCARD_TILE', tileId: change.old });
}

function ledger() {
  return {
    net: 0,
    win: 0,
    self: 0,
    discard: 0,
    loss: 0,
    income: 0,
    paid: 0,
    pureWin: 0,
    threeIncome: 0,
    threePaid: 0,
  };
}
function settle(accounts, events, result) {
  for (const event of events) {
    const hu =
      event.type === 'package-resolved'
        ? event.result
        : event.type === 'hu-resolved'
          ? event
          : null;
    if (!hu) continue;
    const winner = accounts[hu.winnerPlayerIndex];
    winner.win = 1;
    winner.self = Number(hu.source === 'self-draw');
    winner.pureWin = Number(hu.evaluation.patterns.includes('pure-one-suit'));
    const trigger =
      hu.source === 'discard' ? (result.triggerPlayerIndex ?? result.payerPlayerIndex) : undefined;
    if (trigger !== undefined) accounts[trigger].discard = 1;
    const pure = (hu.packageKind ?? hu.kind) === 'three-pure';
    for (const t of event.transfers) {
      const payer = accounts[t.fromPlayerIndex];
      winner.income += t.amount;
      payer.paid += t.amount;
      if (trigger === t.fromPlayerIndex) payer.loss += t.amount;
      if (pure) {
        winner.threeIncome += t.amount;
        payer.threePaid += t.amount;
      }
    }
  }
}

function play(seed, seats, cache, fork) {
  const pairs = [],
    hands = [];
  let start, node, trace, accounts, observations;
  const handAudit = {
    wrapTurns(turns) {
      return {
        reaction(game, seat, _random, debug) {
          if (node?.reaction) return node.reaction;
          const value = turns.reaction(game, seat, noRandom, debug);
          if (node) node.reaction = value;
          return value;
        },
        discard(game, _random, debug, plan) {
          if (!node || game.players[game.currentPlayerIndex].melds.length === 3)
            return turns.discard(game, noRandom, debug, plan);
          const entry = child(node, 'plan/' + JSON.stringify(plan));
          return (entry.discard ??= turns.discard(game, noRandom, debug, plan));
        },
      };
    },
    start(match, random) {
      start = { match, random, wholeHand: true };
      node = child(cache, match.currentHandIndex + '/' + match.currentHand.dealerIndex);
      trace = [];
      accounts = indices.map(ledger);
      observations = indices.map(() => ({ discards: 0, eligible: 0, excluded: {}, changes: [] }));
    },
    end(game, net) {
      assert.equal(
        net.reduce((sum, n) => sum + n, 0),
        0,
      );
      const melds = game.players.map((p) => p.melds.length);
      for (const i of indices) accounts[i].net = net[i];
      const hand = start.match.currentHandIndex;
      hands.push({ dealer: game.dealerIndex, melds, accounts, steps: trace.length });
      if (fork) return;
      for (const seat of indices) {
        const obs = observations[seat];
        if (seats[seat] !== candidate || melds[seat] < 3) {
          assert.equal(obs.discards, 0);
          continue;
        }
        const controlSeats = [...seats];
        controlSeats[seat] = baseline;
        const control = play(seed, controlSeats, cache, start);
        verifyTrace(trace, control.trace, obs.changes);
        if (!obs.changes.length) assert.deepEqual(control.accounts, accounts);
        const meldTypes = game.players[seat].melds.slice(0, 3);
        pairs.push({
          hand,
          seat,
          threePure: threePure(meldTypes),
          ...obs,
          actual: accounts[seat],
          control: control.accounts[seat],
          controlSteps: control.trace.length,
        });
      }
    },
  };
  const result = simulate({
    seed,
    seats,
    evaluation: true,
    fork,
    handAudit,
    auditStep(_hand, action, random, events, result) {
      const key = JSON.stringify(action);
      trace.push(key);
      node = child(node, key);
      if (events.length) settle(accounts, events, result);
      if (random.some((n, i) => n !== start.random[i])) throw Error('Policy RNG changed');
    },
    attackProbe(game, id, plan, _hand, step, attack) {
      if (fork) return;
      const seat = game.currentPlayerIndex,
        player = game.players[seat];
      if (seats[seat] !== candidate || player.melds.length !== 3) return;
      const obs = observations[seat];
      obs.discards++;
      if (attack?.report.reason !== 'minimal') {
        const reason =
          attackExclusions(game, !!plan)[0] ??
          (game.gangPackage.status === 'active' ? 'gang-package' : 'unknown');
        assert.notEqual(reason, 'unknown');
        obs.excluded[reason] = (obs.excluded[reason] ?? 0) + 1;
        return;
      }
      obs.eligible++;
      assert.equal(id, attack.report.chosen);
      if (id !== attack.baseline) {
        obs.changes.push({
          step,
          old: attack.baseline,
          chosen: id,
          wall: game.wall.length,
          hand: player.hand.map((t) => t.id),
          melds: player.melds.map((m) => m.tiles[0].id),
          flowers: player.flowers.length,
        });
      }
    },
  });
  if (result.error)
    throw Error(
      seed + ' ' + seats.join(',') + ' ' + result.error + ' ' + JSON.stringify(result.history),
    );
  assert.deepEqual(result.fallbackEvents, []);
  if (fork) return { trace, accounts };
  const { versions, wallSeeds, dealerIndex, steps } = result;
  assert.equal(hands.length, result.hands);
  for (const seat of indices) {
    const s = result.stats[seat];
    for (const [key, field] of Object.entries({
      net: 'net',
      win: 'wins',
      self: 'selfDraw',
      discard: 'discharges',
      income: 'winIncome',
      loss: 'discardLoss',
    }))
      assert.equal(
        hands.reduce((sum, h) => sum + h.accounts[seat][key], 0),
        s[field],
        field,
      );
    assert.equal(s.fallbacks, 0);
  }
  return { seed, seats, versions, wallSeeds, dealerIndex, steps, hands, pairs };
}

export function auditMatch(row, seed, group, rotation) {
  const seats = layout(group, rotation),
    random = rng(seed);
  assert.equal(row.seed, seed);
  assert.deepEqual(row.seats, seats);
  assert.deepEqual(
    row.versions,
    seats.map((s) => (s === candidate ? '1.5-dev-M' : '1.4.2')),
  );
  assert.equal(row.dealerIndex, Math.floor(random() * 4));
  assert.ok(row.hands.length >= 16 && row.hands.length <= 512);
  assert.deepEqual(
    row.wallSeeds,
    row.hands.map(() => Math.floor(random() * 4294967296)),
  );
  assert.equal(
    row.steps,
    row.hands.reduce((n, h) => n + h.steps, 0),
  );
  let count = 0;
  for (const [hand, h] of row.hands.entries()) {
    assert.equal(h.accounts.length, 4);
    assert.equal(
      h.accounts.reduce((n, a) => n + a.net, 0),
      0,
    );
    for (const seat of indices) {
      if (seats[seat] !== candidate || h.melds[seat] < 3) continue;
      const pair = row.pairs[count++];
      assert.equal(pair.hand, hand);
      assert.equal(pair.seat, seat);
      assert.deepEqual(pair.actual, h.accounts[seat]);
      assert.ok(pair.controlSteps > 0 && pair.eligible >= pair.changes.length);
      assert.equal(
        pair.discards,
        pair.eligible + Object.values(pair.excluded).reduce((a, b) => a + b, 0),
      );
      if (!pair.changes.length) assert.deepEqual(pair.actual, pair.control);
    }
  }
  assert.equal(count, row.pairs.length);
}

export function runSeed(seed, groups = ['A', 'B'], cached = true) {
  const cache = cached ? {} : null;
  const block = {};
  for (const group of groups) {
    block[group] = indices.map((rotation) => {
      const row = play(seed, layout(group, rotation), cache);
      auditMatch(row, seed, group, rotation);
      return row;
    });
  }
  return block;
}
