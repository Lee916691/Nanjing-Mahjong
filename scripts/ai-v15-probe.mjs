import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { faceIndex } from '../packages/game-core/dist/ai/shanten.js';
import { yuque142Turns } from '../packages/game-core/dist/ai/offense.js';
import { registerV15, simulate } from './ai-simulation.mjs';
import { loadV15 } from './ai-v15-register.mjs';

// The current reference is deterministic. Never hand a counterfactual the live RNG.
const noRandom = () => {
  throw Error('Unexpected random reference decision');
};
export function shadowTurns(actual, base) {
  const counts = {
    discards: 0,
    plans: 0,
    changedDiscards: 0,
    reactions: 0,
    changedReactions: 0,
    changedPlans: 0,
    changedKongs: 0,
  };
  let branching = false;
  const turns = {
    reaction(...args) {
      const a = actual.reaction(...args);
      if (branching) return a;
      const b = base.reaction(args[0], args[1], noRandom, false);
      counts.reactions++;
      if (a.action.responseType !== b.action.responseType) counts.changedReactions++;
      else if (a.plan?.tileId !== b.plan?.tileId) counts.changedPlans++;
      return a;
    },
    discard(...args) {
      const a = actual.discard(...args);
      if (branching) return a;
      const unchanged = { ...a, attack: undefined };
      if (args[3]) {
        counts.plans++;
        return unchanged;
      }
      const g = args[0],
        b = base.discard(g, noRandom, false);
      assert.ok(!b.fallback);
      if (a.action.type !== 'DISCARD_TILE' || b.action.type !== 'DISCARD_TILE') {
        if (JSON.stringify(a.action) !== JSON.stringify(b.action)) counts.changedKongs++;
        return unchanged;
      }
      counts.discards++;
      const index = (id) =>
        faceIndex(g.players[g.currentPlayerIndex].hand.find((t) => t.id === id));
      if (index(a.action.tileId) === index(b.action.tileId)) return unchanged;
      counts.changedDiscards++;
      return { ...a, attack: { baseline: b.action.tileId, report: { chosen: a.action.tileId } } };
    },
  };
  return {
    counts,
    turns,
    branch(fn) {
      branching = true;
      try {
        return fn();
      } finally {
        branching = false;
      }
    },
  };
}
// Audit settled transfers only; the observer never receives hidden tiles or a policy RNG.
export function settlementLedger(seat) {
  const ledgers = new Map();
  const blank = () => ({
    wins: 0,
    selfDraw: 0,
    discharges: 0,
    huIncome: 0,
    huPaid: 0,
    otherNet: 0,
    packages: [],
  });
  return {
    auditStep(hand, _action, _random, events, result) {
      if (!events.length) return;
      const row = ledgers.get(hand) ?? blank();
      ledgers.set(hand, row);
      for (const e of events) {
        const hu =
          e.type === 'package-resolved' ? e.result : e.type === 'hu-resolved' ? e : undefined;
        const winner = hu?.winnerPlayerIndex;
        if (winner === seat) {
          row.wins++;
          if (hu.source === 'self-draw') row.selfDraw++;
        }
        if (
          hu?.source === 'discard' &&
          (result?.triggerPlayerIndex ?? result?.payerPlayerIndex) === seat
        )
          row.discharges = 1;
        const kind = hu?.threeMouthResolution ? 'three-mouth' : (hu?.packageKind ?? hu?.kind);
        if (kind)
          row.packages.push({
            kind,
            winner,
            trigger:
              hu.threeMouthResolution?.triggerPlayerIndex ?? result?.triggerPlayerIndex ?? null,
            payers: [...new Set(e.transfers.map((t) => t.fromPlayerIndex))],
            amount: e.transfers.reduce((n, t) => n + t.amount, 0),
          });
        for (const t of e.transfers) {
          const received = t.toPlayerIndex === seat ? t.amount : 0,
            paid = t.fromPlayerIndex === seat ? t.amount : 0;
          if (hu) {
            row.huIncome += received;
            row.huPaid += paid;
          } else row.otherNet += received - paid;
        }
      }
    },
    read(hand, expected, prior = 0) {
      const row = ledgers.get(hand) ?? blank();
      // Before the fork the hand was still live, so all prefix transfers are non-terminal.
      const otherNet = row.otherNet + prior;
      assert.equal(row.huIncome - row.huPaid + otherNet, expected, 'Replay settlement mismatch');
      return { ...row, otherNet };
    },
  };
}
export async function probe(arm, row, seat = 0) {
  const observer = shadowTurns(await loadV15(arm), yuque142Turns());
  const name = registerV15(arm, observer.turns);
  const { seed, seats } = row;
  assert.ok(Number.isInteger(seat) && seat >= 0 && seat < 4);
  assert.deepEqual(
    seats,
    Array.from({ length: 4 }, (_, i) => (seat === i ? name : 'AI_V1_4_2')),
  );
  const cases = [],
    seen = new Set(),
    main = settlementLedger(seat);
  const original = simulate({
    seed,
    seats,
    evaluation: true,
    paired: [name],
    eachAttackChange: true,
    auditStep: main.auditStep,
    onAttackChange({ seat: current, hand, step, match, random, priorNet, attack }) {
      if (current !== seat || seen.has(hand)) return;
      seen.add(hand);
      const prior = priorNet[seat],
        control = settlementLedger(seat);
      main.read(hand, prior);
      const alt = observer.branch(() =>
        simulate({
          seed,
          seats,
          evaluation: true,
          auditStep: control.auditStep,
          fork: { match, random, tile: attack.baseline },
        }),
      );
      assert.ok(!alt.error && !alt.fallbackEvents.length, alt.error);
      const controlNet = prior + alt.outcome.net[seat];
      cases.push({
        hand,
        step,
        reference: attack.baseline,
        candidate: attack.report.chosen,
        prior,
        controlNet,
        control: control.read(hand, controlNet, prior),
      });
    },
  });
  assert.ok(!original.error && !original.fallbackEvents.length, original.error);
  assert.deepEqual(original.wallSeeds, row.wallSeeds);
  assert.equal(original.steps, row.steps);
  assert.equal(original.hands, row.hands);
  assert.deepEqual(
    original.stats.map((s) => s.net),
    row.stats.map((s) => s.net),
  );
  const hands = original.pairedHands.map(([net], i) => main.read(i, net));
  const sum = (k) => hands.reduce((n, h) => n + h[k], 0);
  for (const field of ['wins', 'selfDraw', 'discharges'])
    assert.equal(sum(field), row.stats[seat][field]);
  assert.equal(sum('huIncome'), row.stats[seat].winIncome);
  for (const c of cases) {
    c.actualNet = original.pairedHands[c.hand][0];
    c.actual = hands[c.hand];
    c.gain = c.actualNet - c.controlNet;
  }
  return {
    arm,
    seed,
    seat,
    hands: row.hands,
    ...observer.counts,
    totals: {
      huIncome: sum('huIncome'),
      huPaid: sum('huPaid'),
      otherNet: sum('otherNet'),
      packages: hands.flatMap((h) => h.packages),
    },
    forks: cases.length,
    meanGain: cases.length ? cases.reduce((s, c) => s + c.gain, 0) / cases.length : null,
    cases,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arm = process.argv[2];
  assert.ok(/^[MBCDEFG]$/.test(arm));
  const row = JSON.parse(
    readFileSync(`data/ai-benchmark/v15/dev/${arm}-one.json.jsonl`, 'utf8').split('\n')[0],
  );
  assert.equal(row.seed, 26151000);
  process.stdout.write(JSON.stringify(await probe(arm, row)) + '\n');
}
