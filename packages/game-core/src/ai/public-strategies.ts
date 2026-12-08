import { practiceStrategy } from './strategy.js';
import { balancedStrategy, balancedTurns } from './balanced-defense.js';
import { decideV12DiHu } from './kong.js';

export type RoomBotPengPlan = NonNullable<ReturnType<typeof balancedTurns.reaction>['plan']>;

export const defaultRoomBotVersion = practiceStrategy.version;
const base = { name: '雨雀V1.0.1', strategy: practiceStrategy };
const advanced: { name: string; turns: typeof balancedTurns & { diHu: typeof decideV12DiHu } } = {
  name: '雨雀V1.3.1',
  turns: { ...balancedTurns, diHu: decideV12DiHu },
};
const strategies = new Map<string, typeof base | typeof advanced>([
  [defaultRoomBotVersion, base],
  [balancedStrategy.version, advanced],
]);

export function getRoomBot(version: string): typeof base | typeof advanced | undefined {
  return strategies.get(version);
}
export const roomBotOptions = (mode?: string) =>
  [...strategies]
    .filter(([version]) => {
      if (mode === 'only') return version === balancedStrategy.version;
      if (mode === 'off') return version === defaultRoomBotVersion;
      return true;
    })
    .map(([version, { name }]) => ({ version, name }));
