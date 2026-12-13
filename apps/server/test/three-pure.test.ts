import { describe, it, expect } from 'vitest';
import { advance, apply, choices, restoreRoomRules } from '../src/table.js';
import { threePureRoom } from './three-mouth-fixture.js';
import { Store } from '../src/store.js';

describe('authoritative three-pure reactions', () => {
  it.each([false, true])(
    'uses one offer and one settlement for human or Yuque V1.4.2 (bot=%s)',
    (bot) => {
      const room = threePureRoom();
      expect(choices(room, 1, 'secret').map((c) => c.view.label)).toEqual(['过', '胡']);
      if (bot) room.members[1] = { botVersion: '1.4.2' };
      else room.reactions['1'] = 'hu';
      advance(room);
      expect(room.scores).toMatchObject([
        {
          responsibility: { trigger: 2, payer: 2 },
          calculation: {
            total: 830,
            payments: 1,
            perPayment: 830,
            formula: '(10+80+40+8)×2×3=828',
          },
          transfers: [{ from: 2, to: 1, amount: 830 }],
        },
      ]);
      expect(room.scores[0]!.reason).toContain('three-pure');
      expect(room.botPengPlans).toBeUndefined();
      expect(room.tableEvents.filter((e) => e.type === 'hu')).toHaveLength(1);
      expect(room.tableEvents.filter((e) => e.type === 'score-changed')).toHaveLength(1);
      const changes = [0, 830, -830, 0].map((delta, seat) => ({ seat, delta }));
      expect(room.tableEvents.find((e) => e.type === 'score-changed')).toMatchObject({ changes });
      expect(room.tableEvents.find((e) => e.type === 'hand-settled')).toMatchObject({ changes });
      const store = new Store(':memory:');
      try {
        store.commit(room);
        const restored = store.rooms()[0]!;
        advance(restored);
        expect(restored.scores).toEqual(room.scores);
        expect(restored.match!.cumulativeScores).toEqual([1000, 1830, 170, 1000]);
        expect(restored.tableEvents).toEqual(room.tableEvents);
      } finally {
        store.close();
      }
    },
  );
  it('keeps old fourth-kong scores and completed history unchanged on upgrade', () => {
    const room = threePureRoom();
    const hand = room.match!.currentHand;
    const window = hand.reactionWindow!;
    room.rules = 'V1.0.8';
    hand.legacyThreeMouth = true;
    hand.reactionWindow = {
      ...window,
      availableReactions: window.availableReactions.map((a) =>
        a.playerIndex === 1 ? { ...a, responseTypes: ['pass', 'peng', 'ming-gang'] } : a,
      ),
    };
    room.reactions['1'] = 'ming-gang';
    advance(room);
    expect(room.scores.map((s) => s.calculation!.total)).toEqual([20, 840]);
    const archived = JSON.parse(JSON.stringify(room));
    archived.rules = 'V1.0.11';
    delete archived.match.currentHand.legacyThreeMouth;
    const restored = restoreRoomRules(structuredClone(archived));
    advance(restored);
    expect(restored.rules).toBe('V1.0.16');
    expect(restored.scores).toEqual(archived.scores);
    expect(restored.match).toEqual(archived.match);
  });
  it.each(['peng', 'ming-gang'] as const)(
    'rejects a forged %s and retires old pending claims on restore',
    (responseType) => {
      const room = threePureRoom();
      for (const playerIndex of [3, 0])
        apply(room, { type: 'SUBMIT_REACTION', playerIndex, responseType: 'pass' });
      expect(() => apply(room, { type: 'SUBMIT_REACTION', playerIndex: 1, responseType })).toThrow(
        '不合法',
      );
      const raw = JSON.parse(JSON.stringify(threePureRoom()));
      raw.rules = 'V1.0.11';
      raw.reactions = { '1': responseType, '3': 'pass' };
      raw.match.currentHand.reactionWindow.availableReactions.find(
        (a: { playerIndex: number }) => a.playerIndex === 1,
      ).responseTypes = ['pass', 'peng', 'ming-gang'];
      const restored = restoreRoomRules(raw);
      expect(restored.rules).toBe('V1.0.16');
      expect(restored.reactions).toEqual({ '3': 'pass' });
      expect(choices(restored, 1, 'secret').map((c) => c.view.kind)).toEqual(['pass', 'hu']);
      restored.reactions['1'] = 'hu';
      advance(restored);
      expect(restored.scores[0]!.calculation!.total).toBe(830);
    },
  );
});
