import type { GameState } from '../state.js';
import { assessAttack } from './attack.js';
import { balancedTurns } from './balanced-defense.js';
import { publicThreats } from './defense.js';
import { createAiObservation } from './observation.js';

export function attackExclusions(game: GameState, plan: boolean) {
  const seat = game.currentPlayerIndex,
    source = game.selfDrawProvenance?.source;
  return [
    plan && 'peng-plan',
    source !== 'wall-head' && source !== 'initial-dealer' && (source ?? 'no-draw'),
    game.diHuDeclarations?.declarations.some((d) => d.playerIndex === seat) && 'di-hu',
    publicThreats(game, seat).length > 0 && 'defense',
  ].filter((r): r is string => typeof r === 'string');
}

type Discard = typeof balancedTurns.discard;
interface AttackTurns {
  reaction: typeof balancedTurns.reaction;
  discard(...args: Parameters<Discard>): Omit<ReturnType<Discard>, 'analysis'> & {
    analysis?: unknown;
    attack?: { baseline: string; report: ReturnType<ReturnType<typeof assessAttack>> };
  };
}
export function attackTurns(window: 0 | 2 | 4, lambda = 0): AttackTurns {
  return {
    reaction: balancedTurns.reaction,
    discard(...args: Parameters<typeof balancedTurns.discard>) {
      const [game, , debug, plan] = args,
        old = balancedTurns.discard(...args);
      if (
        old.fallback ||
        old.action.type !== 'DISCARD_TILE' ||
        attackExclusions(game, !!plan).length
      )
        return old;
      const id = old.action.tileId,
        o = createAiObservation(game);
      const baseline = o.legalDiscards.find((t) => t.id === id)?.id;
      if (!baseline) throw Error('Illegal baseline attack discard');
      const report = assessAttack(o, baseline)(window, { lambda, details: debug });
      return {
        ...old,
        attack: { baseline, report },
        action: { type: 'DISCARD_TILE' as const, tileId: report.chosen },
        analysis: debug ? { baseline, ...report } : undefined,
      };
    },
  };
}
