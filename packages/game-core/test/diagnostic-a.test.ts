import { describe, expect, it } from 'vitest';
import { createGame, createNanjingMahjongDeck } from '../src/index.js';
import type { OrdinaryHandTile } from '../src/state.js';
import { tileForFace } from '../src/hu.js';
import { faces } from '../src/ai/discard.js';
import { createAiObservation } from '../src/ai/observation.js';
import { diagnoseDiscard } from '../src/ai/diagnostic-a.js';

function fixture(lastSource = 2) {
  const game = createGame();
  const triplet = (index: number) =>
    ([1, 2, 3] as const).map((copy) => tileForFace(faces[index]!, copy));
  const melds = [0, 1, 2].map((index) => {
    const tiles = triplet(index);
    return {
      id: `peng-${index}`,
      type: 'peng' as const,
      tiles,
      claimedTileId: tiles[0]!.id,
      fromPlayerIndex: index === 2 ? lastSource : 2,
    };
  });
  const hand = [...triplet(3), tileForFace(faces[8]!, 1), tileForFace(faces[18]!, 1)];
  const owned = new Set([...hand, ...melds.flatMap((m) => m.tiles)].map((t) => t.id));
  const rest = createNanjingMahjongDeck().filter(
    (t): t is OrdinaryHandTile => t.category !== 'flower' && !owned.has(t.id),
  );
  game.phase = 'playing';
  game.turnStage = 'waiting-for-discard';
  game.players[0] = { ...game.players[0]!, hand, melds };
  for (const seat of [1, 2, 3])
    game.players[seat] = { ...game.players[seat]!, hand: rest.splice(0, 13) };
  game.wall = rest;
  return game;
}

describe('offline discard diagnostics A', () => {
  it('keeps the original entity while evaluating each legal face once without mutating inputs', () => {
    const o = createAiObservation(fixture());
    const exclusions = Object.freeze(['three-melds']);
    const before = structuredClone(o);
    const report = diagnoseDiscard(o, 'wan-4-3', exclusions);
    expect(o).toStrictEqual(before);
    expect(report.selectedTileId).toBe('wan-4-3');
    expect(report.exclusions).toEqual(exclusions);
    expect(report.knownCounts).toEqual(o.knownCounts);
    expect(report.candidates.map((c) => c.tileId).sort()).toEqual([
      'tong-1-1',
      'wan-4-1',
      'wan-9-1',
    ]);
    expect(JSON.parse(JSON.stringify(report))).toStrictEqual(report);
    expect(report.threePure).toBe('wan');
    expect(report.mouth).toEqual({ status: 'active', payerPlayerIndex: 2 });
    const mixed = diagnoseDiscard(createAiObservation(fixture(1)), 'tong-1-1', []);
    expect(mixed.mouth).toEqual({ status: 'invalid' });
    expect(mixed.threePure).toBe('wan');
  });

  it('computes routes after discard and distinguishes exhausted structural waits', () => {
    const o = createAiObservation(fixture());
    const row = (knownCounts: readonly number[]) =>
      diagnoseDiscard({ ...o, knownCounts }, 'tong-1-1', []).candidates.find(
        (c) => c.tileId === 'tong-1-1',
      )!;
    const live = row(o.knownCounts);
    expect(live).toMatchObject({
      shanten: 0,
      standard: 0,
      sevenPairs: null,
      legalUnknown: 3,
      structuralWaits: [8],
    });
    expect(live.routes).toContainEqual({
      name: 'pure-one-suit',
      shanten: 0,
      improving: [{ index: 8, unknown: 3 }],
    });
    const dead = row(o.knownCounts.map((n, i) => (i === 8 ? 4 : n)));
    expect(dead).toMatchObject({ legalUnknown: 0, structuralWaits: [8] });
    expect(dead.routes.flatMap((r) => r.improving).some((f) => f.index === 8)).toBe(false);
  });

  it('rejects illegal copies and invalid known counts', () => {
    const o = createAiObservation(fixture());
    const restricted = { ...o, legalDiscards: [o.hand[0]!] };
    expect(() => diagnoseDiscard(restricted, 'wan-4-2', [])).toThrow(RangeError);
    const absent = tileForFace(faces[3]!, 4);
    expect(() => diagnoseDiscard({ ...o, legalDiscards: [absent] }, absent.id, [])).toThrow(
      RangeError,
    );
    for (const value of [-1, 5, 0.5, NaN, 2]) {
      const knownCounts = [...o.knownCounts];
      knownCounts[3] = value;
      expect(() => diagnoseDiscard({ ...o, knownCounts }, 'wan-4-1', [])).toThrow(RangeError);
    }
    expect(() =>
      diagnoseDiscard({ ...o, knownCounts: o.knownCounts.slice(1) }, 'wan-4-1', []),
    ).toThrow(RangeError);
  });

  it('ignores permutations across hidden hands and wall', () => {
    const game = fixture();
    const read = () => diagnoseDiscard(createAiObservation(game), 'tong-1-1', []);
    const before = read();
    const other = game.players[1]!;
    const hand = [...other.hand];
    game.wall.reverse();
    const hidden = game.wall[0] as OrdinaryHandTile;
    game.wall[0] = hand[0]!;
    hand[0] = hidden;
    game.players[1] = { ...other, hand };
    expect(read()).toStrictEqual(before);
  });
});
