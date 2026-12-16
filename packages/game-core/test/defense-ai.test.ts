import { describe, expect, it } from 'vitest';
import {
  applyAction,
  evaluateDiscards,
  createAiObservation,
  createGame,
  createNanjingMahjongDeck,
  getRoomBot,
} from '../src/index.js';
import type { Meld, OrdinaryHandTile } from '../src/index.js';
import {
  publicThreats,
  discardRisk,
  defendDiscard,
  decideV13Reaction,
  decideV13Discard,
} from '../src/ai/defense.js';
import { decideV12Reaction, decideV12Discard } from '../src/ai/kong.js';
import { yuque151Turns } from '../src/ai/yuque-151.js';
import { plainStrategy } from '../src/ai/tingfeng/pace.js';
import { yuque15Turns } from '../src/ai/offense.js';
import { faceIndex } from '../src/ai/shanten.js';

const deck = createNanjingMahjongDeck();
const tile = (face: string, copy = 1) =>
  deck.find((t) => t.id === `${face}-${copy}`) as OrdinaryHandTile;
const meld = (face: string, type: Meld['type'] = 'peng', source = 0): Meld => ({
  id: face,
  type,
  tiles: [1, 2, 3, 4].slice(0, type === 'peng' ? 3 : 4).map((c) => tile(face, c)),
  ...(type === 'an-gang' ? {} : { fromPlayerIndex: source, claimedTileId: tile(face).id }),
});
function game(
  melds: Meld[] = [],
  river: OrdinaryHandTile[] = [],
  hand = [
    tile('wan-5'),
    tile('tong-5'),
    tile('tong-5', 2),
    tile('tong-5', 3),
    ...[
      'wan-6',
      'wan-7',
      'wan-8',
      'wan-9',
      'tiao-4',
      'tiao-5',
      'tiao-6',
      'tong-6',
      'tong-7',
      'wind-north',
    ].map((f) => tile(f)),
  ],
) {
  const g = createGame();
  g.phase = 'playing';
  g.turnStage = 'waiting-for-discard';
  g.pendingAction = { type: 'discard', seat: 'east', playerIndex: 0 };
  g.players[0] = { ...g.players[0]!, hand };
  g.players[1] = { ...g.players[1]!, melds, discardPile: river.map((tile) => ({ tile })) };
  return g;
}
const two = [meld('wan-1'), meld('tiao-2', 'ming-gang')];
const ans = [meld('wan-1', 'an-gang'), meld('tiao-2', 'an-gang')];
function decision(g: ReturnType<typeof game>, preferred = g.players[0]!.hand[0]!.id) {
  return defendDiscard(createAiObservation(g), publicThreats(g, 0), preferred).chosen;
}
const risk = (g: ReturnType<typeof game>, face: string, known = 1, seat = 0) =>
  discardRisk(tile(face), known, publicThreats(g, seat), 80);
describe('V1.3 public defense', () => {
  it.each([two, ans].map((x) => [x] as const))('avoids supplying the third mouth', (ms) => {
    const g = game(ms);
    expect(risk(g, 'wan-5').third).toBeGreaterThan(0);
    expect(decision(g)).toBe(tile('tong-5').id);
  });
  it.each(['peng', 'ming-gang'] as const)(
    'two concealed kongs then %s from this seat activates payer-only defense',
    (type) => {
      const g = game([...ans, meld('tong-3', type)]);
      expect(risk(g, 'wan-5').fourth).toBeGreaterThan(0);
      expect(risk(g, 'wan-5', 1, 2).fourth).toBe(0);
      expect(decision(g)).toBe(tile('tong-5').id);
    },
  );
  it('mixed sources permanently invalidate; a third concealed kong cannot lock later', () => {
    for (const ms of [
      [two[0]!, meld('tiao-2', 'peng', 2), meld('tong-3')],
      [...ans, meld('tong-3', 'an-gang'), meld('wan-4')],
    ])
      expect(risk(game(ms), 'wan-5')).toMatchObject({ third: 0, fourth: 0 });
  });
  it('upgraded peng is still one mouth with the original source', () => {
    expect(risk(game([meld('wan-1', 'bu-gang')]), 'wan-5').third).toBe(0);
    expect(risk(game([meld('wan-1', 'bu-gang'), two[1]!]), 'wan-5').third).toBeGreaterThan(0);
  });
  it('all risky mouths prefer fewer unknown pairs, not a discard assumed safe', () => {
    const g = game(two);
    g.players[0] = {
      ...g.players[0]!,
      hand: g.players[0]!.hand.map((t) => (t.id === 'tong-5-3' ? tile('tong-9') : t)),
    };
    expect(decision(g)).toBe(tile('tong-5').id);
  });
  it.each([
    ['wan', ['wan-1', 'wan-2', 'wan-3'], Array.from({ length: 9 }, (_, i) => `wan-${i + 1}`)],
    [
      'wind',
      ['wind-east', 'wind-south', 'wind-west'],
      ['wind-east', 'wind-south', 'wind-west', 'wind-north'],
    ],
  ] as const)('%s three-pure bans the whole group even with off-suit discards', (_, ms, faces) => {
    const g = game(
      ms.map((f) => meld(f)),
      [tile('tong-9')],
    );
    for (const f of faces) expect(risk(g, f, 4).hard).toBeGreaterThan(0);
    expect(risk(g, 'tong-5').hard).toBe(0);
    g.players[1] = { ...g.players[1]!, melds: [...g.players[1]!.melds, meld('tiao-4', 'an-gang')] };
    expect(risk(g, faces[0]).hard).toBe(0);
  });
  it.each([
    ['wan-5', [3, 4, 5, 6, 7]],
    ['wan-2', [1, 2, 3, 4]],
    ['tiao-9', [7, 8, 9]],
  ] as const)('rack %s uses the full bounded range', (f, ranks) => {
    const g = game();
    g.globalRacks = { 1: { active: true, tile: tile(f), wait: tile('tong-9') } };
    for (let i = 1; i <= 9; i++)
      expect(risk(g, `${f.split('-')[0]}-${i}`).hard > 0).toBe(ranks.some((r) => r === i));
    expect(risk(g, 'tong-9').hard).toBe(0);
  });
  it('wind rack covers all winds, not the hidden wait; disappears on invalidation', () => {
    const g = game();
    g.globalRacks = {
      1: {
        tile: tile('wind-east'),
        active: true,
        get wait(): never {
          throw Error('private wait');
        },
      },
    };
    for (const f of ['east', 'south', 'west', 'north'])
      expect(risk(g, 'wind-' + f).hard).toBeGreaterThan(0);
    g.globalRacks[1]!.active = false;
    expect(risk(g, 'wind-south').hard).toBe(0);
  });
  it('claimed river entity counted once: three known not safe, fourth owned releases only rack risk', () => {
    const m = meld('tong-5');
    const g = game([], [], [tile('tong-5', 4), tile('tong-7')]);
    g.players[0] = {
      ...g.players[0]!,
      melds: ['wan-1', 'wan-2', 'wan-3', 'tiao-1'].map((f) => meld(f, 'an-gang')),
    };
    g.players[2] = { ...g.players[2]!, melds: [m] };
    g.players[1] = {
      ...g.players[1]!,
      discardPile: [{ tile: tile('tong-5'), claimedByMeldId: m.id }],
    };
    g.globalRacks = { 1: { tile: tile('tong-6'), active: true, wait: tile('wan-8') } };
    expect(createAiObservation(g).knownCounts[faceIndex(tile('tong-5'))]).toBe(4);
    expect(risk(g, 'tong-5', 3).hard).toBeGreaterThan(0);
    expect(risk(g, 'tong-5', 4).hard).toBe(0);
    expect(decision(g, tile('tong-7').id)).toBe(tile('tong-5', 4).id);
  });
  it('all hard: prefer lower estimated package loss; single legal entity always submitted', () => {
    const g = game(
      [],
      [],
      [
        tile('wan-5'),
        tile('tong-5'),
        tile('tong-5', 2),
        tile('tong-5', 3),
        ...['wan-3', 'wan-4', 'wan-6', 'wan-7', 'tong-3', 'tong-4', 'tong-6', 'tong-7'].map((f) =>
          tile(f),
        ),
        tile('wan-3', 2),
        tile('wan-4', 2),
      ],
    );
    g.globalRacks = {
      1: { tile: tile('wan-5'), active: true, wait: tile('tong-9') },
      2: { tile: tile('tong-5'), active: true, wait: tile('wan-9') },
    };
    expect(decision(g)).toBe(tile('tong-5').id);
    const o = createAiObservation(g);
    expect(
      defendDiscard({ ...o, legalDiscards: [tile('wan-5')] }, publicThreats(g, 0)).chosen,
    ).toBe(tile('wan-5').id);
  });
  it('one meld is not a big-hand signal; mixed-suit pungs penalize fresh tiles without a hard ban', () => {
    expect(risk(game([two[0]!]), 'wan-5').soft).toBe(0);
    const g = game([two[0]!, meld('tiao-2', 'peng', 2)]);
    expect(risk(g, 'wan-5').soft).toBeGreaterThan(risk(g, 'wan-5', 3).soft);
    expect(risk(g, 'wan-5').hard).toBe(0);
  });
  it.each(['wan-2', 'wind-east'])('flush and mixed flush are only soft signals (%s)', (f) => {
    const g = game([two[0]!, meld(f, 'peng', 2)], [tile('tong-7'), tile('tiao-8')]);
    expect(risk(g, 'wan-5').soft).toBeGreaterThan(risk(g, 'tong-5').soft);
    expect(risk(g, 'wan-5').hard).toBe(0);
  });
  it('no signal retains V1.2, and a closed room cannot select V1.3', () => {
    const g = game();
    expect(decideV13Discard(g).action).toEqual(decideV12Discard(g).action);
    expect(getRoomBot('1.3')).toBeUndefined();
  });
});

function hand(pattern: string) {
  const counts = new Map<string, number>();
  return pattern.split('/').flatMap((part, i) =>
    Array.from(part, (r) => {
      const f =
        i === 3
          ? 'wind-' + ['east', 'south', 'west', 'north'][Number(r) - 1]
          : ['wan', 'tiao', 'tong'][i] + '-' + r;
      const c = (counts.get(f) ?? 0) + 1;
      counts.set(f, c);
      return tile(f, c);
    }),
  );
}
function flushGame(pattern: string) {
  const g = game(
    ['wan-2', 'wan-3'].map((f, i) => ({
      ...meld(f, 'peng', i + 2),
      tiles: [2, 3, 4].map((c) => tile(f, c)),
      claimedTileId: tile(f, 2).id,
    })),
    [],
    hand(pattern),
  );
  return g;
}
it('weak shape actually switches equal-efficiency discards away from the indicated flush', () => {
  const g = flushGame('147/147/147/11234');
  expect(decideV12Discard(g).action).toMatchObject({ tileId: 'wan-1-1' });
  expect(decideV13Discard(g)).toMatchObject({
    action: { tileId: 'tiao-1-1' },
    fallback: undefined,
  });
});
it('keeps a live tenpai discard despite a safer ordinary flush alternative, including late wall', () => {
  const g = flushGame('123459/123/123/11');
  g.players[0] = {
    ...g.players[0]!,
    flowers: deck.filter((t) => t.category === 'flower').slice(0, 4),
  };
  for (const n of [50, 3]) {
    g.wall = deck.slice(0, n);
    const o = createAiObservation(g);
    const top = evaluateDiscards(o)[0]!;
    expect(top.shanten).toBe(0);
    expect(top.legalUnknown).toBeGreaterThan(0);
    expect(top.tileId).toMatch(/^wan-/);
    expect(defendDiscard(o, publicThreats(g, 0)).chosen).toBe(top.tileId);
  }
});
it('defense never inspects hidden hands, private mouth state, rack wait, or wall order', () => {
  const g = flushGame('147/147/147/11234');
  const before = decision(g);
  const lengthOnly = (tiles: OrdinaryHandTile[]) =>
    new Proxy(tiles, {
      get(a, k) {
        if (k !== 'length') throw Error('private entity read');
        return a.length;
      },
    });
  g.players[1] = { ...g.players[1]!, hand: lengthOnly(hand('123/123/1/')) };
  g.wall = lengthOnly([]);
  Object.defineProperty(g, 'threeMouthState', {
    get() {
      throw Error('private tracker');
    },
  });
  expect(decision(g)).toBe(before);
});
it('does not fold a legal self-draw under a rack threat', () => {
  const h = hand('123456789/123//11');
  const g = game([], [], h);
  g.players[0] = {
    ...g.players[0]!,
    flowers: deck.filter((t) => t.category === 'flower').slice(0, 4),
  };
  g.selfDrawProvenance = { playerIndex: 0, tileId: h.at(-1)!.id, source: 'wall-head' };
  g.globalRacks = { 1: { tile: tile('wind-west'), wait: tile('wind-north'), active: true } };
  expect(decideV13Discard(g).action.type).toBe('DECLARE_SELF_DRAW_HU');
});
it('a V1.2 peng plan inside an active rack is revised before submission, not after the peng', () => {
  const discard = tile('wan-1', 4),
    g = game([], [], [discard]);
  const h = hand('111238/123/123/1');
  g.players[1] = {
    ...g.players[1]!,
    hand: h,
    flowers: deck.filter((t) => t.category === 'flower').slice(8, 12),
  };
  g.wall = deck.filter((t) => !h.some((x) => x.id === t.id) && t.id !== discard.id).slice(0, 60);
  g.globalRacks = { 2: { tile: tile('wan-9'), wait: tile('tong-9'), active: true } };
  const window = applyAction(g, { type: 'DISCARD_TILE', tileId: discard.id });
  const original = decideV12Reaction(window, 1);
  expect(original.plan?.tileId).toBe('wan-8-1');
  const d = decideV13Reaction(window, 1, Math.random, true);
  expect(d.action).toEqual(original.action);
  expect(d.plan).toBeDefined();
  expect(d.plan!.tileId).not.toBe(original.plan!.tileId);
  expect(d.analysis).toMatchObject({ plannedDiscard: d.plan!.tileId });
  let response = applyAction(window, d.action);
  while (response.pendingAction.type === 'reaction') {
    response = applyAction(response, {
      type: 'SUBMIT_REACTION',
      playerIndex: response.pendingAction.playerIndex!,
      responseType: 'pass',
    });
  }
  const after = applyAction(response, { type: 'RESOLVE_REACTION_WINDOW' });
  const submitted = decideV13Discard(after, Math.random, true, d.plan);
  expect(submitted.fallback).toBeUndefined();
  expect(submitted.action).toEqual({ type: 'DISCARD_TILE', tileId: d.plan!.tileId });
  expect(applyAction(after, submitted.action).lastDiscard?.tileId).toBe(d.plan!.tileId);
});

it('two visible pungs alone favor a previously discarded face at equal efficiency', () => {
  const g = game(
    [meld('wan-2', 'peng', 2), meld('tong-3', 'peng', 3)],
    ['tong-9', 'wan-5', 'wind-south', 'tong-2', 'tiao-9', 'tong-6'].map((f) => tile(f, 4)),
    [
      'wan-4',
      'tong-4',
      'tiao-9',
      'tiao-8',
      'tiao-1',
      'wind-south',
      'wan-5',
      'wan-3',
      'tiao-6',
      'wind-west',
      'tiao-2',
      'wan-8',
      'tiao-5',
    ]
      .map((f) => tile(f))
      .concat(tile('wind-west', 2)),
  );
  const d = defendDiscard(createAiObservation(g), publicThreats(g, 0));
  expect(d.baseline).toBe('tong-4-1');
  expect(d.chosen).toBe('wind-south-1');
});
it('effective three-pure overrides the rack four-copy exception, then the original discard is restored', () => {
  const ms = ['wan-1', 'wan-2', 'wan-3'].map((f, i) => meld(f, 'peng', (i % 2) + 2));
  const g = game(ms, [tile('wan-5', 2), tile('wan-5', 3), tile('wan-5', 4)]);
  g.globalRacks = { 2: { tile: tile('wan-6'), active: true, wait: tile('tong-1') } };
  expect(risk(g, 'wan-5', 4).hard).toBe(1);
  expect(decision(g)).not.toBe(tile('wan-5').id);
  g.players[1] = { ...g.players[1]!, melds: [...ms, meld('tiao-1', 'an-gang')] };
  expect(risk(g, 'wan-5', 4).hard).toBe(0);
  const o = createAiObservation(g);
  const only = { ...o, legalDiscards: [tile('wan-5'), tile('tong-5')] };
  expect(defendDiscard(only, publicThreats(g, 0), tile('wan-5').id).chosen).toBe(tile('wan-5').id);
});
it('after rack invalidation the exact baseline discard is available again', () => {
  const g = game();
  const base = decideV12Discard(g).action;
  expect(base.type).toBe('DISCARD_TILE');
  if (base.type !== 'DISCARD_TILE') throw Error('Fixture needs a discard');
  const marker = g.players[0]!.hand.find((t) => t.id === base.tileId)!;
  g.globalRacks = { 1: { tile: marker, active: true, wait: tile('wind-west') } };
  expect(decideV13Discard(g).action).not.toEqual(base);
  g.globalRacks[1]!.active = false;
  expect(decideV13Discard(g).action).toEqual(base);
});
it('unavoidable racks with equal unseen counts prefer the smaller public package payment', () => {
  const g = game([], [], [tile('wan-5'), tile('tong-5')]);
  g.players[0] = {
    ...g.players[0]!,
    melds: ['wind-east', 'wind-south', 'wind-west', 'wind-north'].map((f) => meld(f, 'an-gang')),
  };
  g.players[2] = {
    ...g.players[2]!,
    flowers: deck.filter((t) => t.category === 'flower').slice(0, 1),
  };
  g.globalRacks = {
    1: { tile: tile('wan-4'), wait: tile('wan-8'), active: true },
    2: { tile: tile('tong-4'), wait: tile('tong-8'), active: true },
  };
  expect(risk(g, 'wan-5').loss).toBeGreaterThan(risk(g, 'tong-5').loss);
  expect(decision(g)).toBe(tile('tong-5').id);
});

it('an unavoidable wind three-pure hu carries the forced pure-global payment', () => {
  const g = game(
    ['wind-east', 'wind-south', 'wind-west'].map((f, i) => meld(f, 'peng', (i % 2) + 2)),
  );
  const [target] = publicThreats(g, 0);
  expect(risk(g, 'wind-north', 3).loss).toBe(target!.pureGlobalCost);
});

describe('雨雀 V1.5.1 四人弃牌', () => {
  function turn(shape: string, hard: number) {
    const g = game([], [], hand(shape));
    g.players[0] = {
      ...g.players[0]!,
      flowers: deck.filter((t) => t.category === 'flower').slice(0, hard),
    };
    g.selfDrawProvenance = {
      playerIndex: 0,
      source: 'wall-head',
      tileId: g.players[0]!.hand.at(-1)!.id,
    };
    g.wall = deck.slice(0, 60);
    return g;
  }
  it('uses ordinary pace on both sides of the gate, independently of hidden hands and wall order', () => {
    for (const hard of [3, 4]) {
      const g = turn('345/678/5688/3344', hard);
      const speed = plainStrategy.choose(createAiObservation(g));
      const result = yuque151Turns.discard(g, undefined, true);
      expect(result).toMatchObject({ action: { tileId: speed }, analysis: { reason: 'pace' } });
      if (hard === 4) expect(speed).toBe('tong-8-1');
      g.players[1] = { ...g.players[1]!, hand: hand('123/123/123/1134') };
      g.wall.reverse();
      expect(yuque151Turns.discard(g).action).toEqual(result.action);
    }
  });
  it('does not feed a visible global rack even if the speed policy prefers it', () => {
    const g = turn('345/678/5688/3344', 4);
    g.globalRacks = { 1: { active: true, tile: tile('tong-9'), wait: tile('wan-2') } };
    const decision = yuque151Turns.discard(g, undefined, true);
    expect(decision.analysis).toMatchObject({
      reason: 'defense',
      defense: { baseline: 'tong-8-1', risk: { hard: 0 } },
    });
    g.globalRacks[1]!.wait = tile('tiao-2');
    expect(yuque151Turns.discard(g).action).toEqual(decision.action);
  });
  it('defends the speed plan before the claim and plays the approved tile exactly once', () => {
    const discard = tile('wan-1', 4);
    const g = game([], [], [discard]);
    const h = hand('11/34567/123/224');
    const flowers = deck.filter((t) => t.category === 'flower').slice(0, 4);
    g.players[1] = { ...g.players[1]!, hand: h, flowers };
    g.wall = deck
      .filter(
        (t) =>
          t !== discard && !h.some((x) => x.id === t.id) && !flowers.some((x) => x.id === t.id),
      )
      .slice(0, 60);
    const offered = applyAction(g, { type: 'DISCARD_TILE', tileId: discard.id });
    const fast = yuque151Turns.reaction(offered, 1, undefined, true);
    expect(fast.analysis).toMatchObject({ reason: expect.stringMatching(/^pace:/) });
    expect(fast.plan?.tileId).toBe('wind-north-1');
    offered.globalRacks = { 2: { active: true, tile: tile('wind-east'), wait: tile('tong-7') } };
    const guarded = yuque151Turns.reaction(offered, 1, undefined, true);
    expect(guarded.action).toEqual(fast.action);
    expect(guarded.plan?.tileId).toBeDefined();
    expect(guarded.plan?.tileId).not.toMatch(/^wind-/);
    expect(guarded.analysis).toMatchObject({
      defense: { baseline: fast.plan!.tileId, risk: { hard: 0 } },
    });
    let response = applyAction(offered, guarded.action);
    while (response.pendingAction.type === 'reaction')
      response = applyAction(response, {
        type: 'SUBMIT_REACTION',
        playerIndex: response.pendingAction.playerIndex!,
        responseType: 'pass',
      });
    const after = applyAction(response, { type: 'RESOLVE_REACTION_WINDOW' });
    const submitted = yuque151Turns.discard(after, undefined, true, guarded.plan);
    expect(submitted.action).toEqual({ type: 'DISCARD_TILE', tileId: guarded.plan!.tileId });
    expect(applyAction(after, submitted.action).lastDiscard?.tileId).toBe(guarded.plan!.tileId);
  });
  it('keeps the room policy for live waits and replacement draws', () => {
    const ready = turn('123459/123/123/11', 4);
    const replacement = turn('345/678/5688/3344', 4);
    replacement.selfDrawProvenance = {
      ...replacement.selfDrawProvenance!,
      source: 'flower-replacement',
      formedFlowerKongDuringReplacement: false,
    };
    for (const g of [ready, replacement])
      expect(yuque151Turns.discard(g).action).toEqual(yuque15Turns().discard(g).action);
  });
});
