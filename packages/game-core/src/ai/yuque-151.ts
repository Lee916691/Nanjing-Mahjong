import { attackExclusions } from './attack-turns.js';
import { defendBalanced } from './balanced-defense.js';
import { defenseTurns, publicThreats } from './defense.js';
import { decideV12DiHu, decideV12Reaction } from './kong.js';
import { createAiObservation, type PengObservation } from './observation.js';
import { yuque15Turns } from './offense.js';
import { analyzePeng } from './peng.js';
import { routes } from './peng-routes.js';
import { decideReactionTurn, type DiscardStrategy } from './strategy.js';
import { plainStrategy } from './tingfeng/pace.js';
import { distance, without } from './tingfeng/routes.js';

const released = yuque15Turns();
const name = 'AI_V1_5_1';

export const yuque20Version = '2.0';

// A possible distant flush is not by itself a reason to turn down a fast call.
// Keep Yuque's choice when the route is close or actually sets the valuation.
function hasPlan(hand: ReturnType<typeof analyzePeng>['pass']) {
  const { mouth, pure } = hand.special;
  return (
    pure !== null ||
    mouth.status === 'active' ||
    (mouth.status === 'tracking' && mouth.mouthCount >= 2) ||
    hand.routes.some(
      (r) =>
        r.name !== 'standard' &&
        r.value > 0 &&
        (r.value >= hand.natural || (r.shanten <= 2 && r.shanten <= hand.shanten)),
    )
  );
}

function peng(o: PengObservation) {
  const old = analyzePeng(o);
  if (old.terminal || o.melds.length === 3 || hasPlan(old.pass) || (old.peng && hasPlan(old.peng)))
    return { ...old, strategy: name, reason: 'route: ' + old.reason };
  const speed = plainStrategy.peng(o);
  return { ...speed, strategy: name, reason: 'pace: ' + speed.reason };
}

export const yuque151Strategy: DiscardStrategy & { peng: NonNullable<DiscardStrategy['peng']> } = {
  ...plainStrategy,
  name,
  version: '1.5.1-dev',
  peng,
};

// Keep the V1.5 kong comparison, including simultaneous hu / ming-gang options.
// Both types of peng plan pass through the same post-claim defense projection.
const { reaction } = defenseTurns(defendBalanced, (game, seat, random, debug) => {
  const legal = game.reactionWindow?.availableReactions.find(
    (r) => r.playerIndex === seat,
  )?.responseTypes;
  if (
    !legal?.includes('peng') ||
    !legal.includes('pass') ||
    legal.includes('hu') ||
    legal.includes('ming-gang')
  )
    return decideV12Reaction(game, seat, random, debug);
  return decideReactionTurn(game, yuque151Strategy, seat, random, debug);
});

export const yuque151Turns: ReturnType<typeof yuque15Turns> & { diHu: typeof decideV12DiHu } = {
  diHu: decideV12DiHu,
  reaction,
  discard(...args) {
    const [game, , debug, plan, observe] = args;
    const old = released.discard(...args);
    if (
      old.action.type !== 'DISCARD_TILE' ||
      old.fallback ||
      game.players.length !== 4 ||
      game.ruleSetId !== 'nanjing-open' ||
      game.legacyThreeMouth ||
      game.gangPackage.status === 'active' ||
      game.players[game.currentPlayerIndex]!.melds.length >= 4 ||
      (!old.attack && attackExclusions(game, !!plan).some((r) => r !== 'defense'))
    )
      return old;

    const baseline = old.action.tileId;
    const o = createAiObservation(game);
    const windGuard =
      game.specialDiscardTracking.windSequences[o.playerIndex]!.winds.length >= 2 &&
      o.hand.find((t) => t.id === baseline)!.category === 'wind';
    const standing = without(o, baseline);
    const { shanten } = distance(standing, { kind: 'ordinary' });
    if (shanten <= 0 || windGuard) return old;
    const route =
      (old.attack && old.attack.baseline !== baseline) ||
      (shanten <= 2 &&
        routes(standing).some(
          (r) =>
            r.shanten <= shanten && o.knownCounts.some((n, i) => n < 4 && r.improving & (1 << i)),
        ));
    const preferred = route ? baseline : plainStrategy.choose(o);
    // A public threat is not a reason to disable the pace search. It is a veto
    // over its result, using exactly the room policy's risk and live-wait rules.
    const threats = publicThreats(game, o.playerIndex);
    const defense = threats.length ? defendBalanced(o, threats, preferred, observe) : undefined;
    const chosen = defense?.chosen ?? preferred;
    const reason = chosen !== preferred ? 'defense' : route ? 'route' : 'pace';
    return {
      action: { type: 'DISCARD_TILE', tileId: chosen },
      attack: { baseline, report: { chosen, reason } },
      analysis: debug
        ? { strategy: name, baseline, preferred, chosen, reason, defense }
        : undefined,
    };
  },
};
