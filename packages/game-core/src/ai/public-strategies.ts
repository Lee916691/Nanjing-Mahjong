import { yuque142Turns, yuque142Version } from './offense.js';
import { practiceStrategy } from './strategy.js';
import { balancedStrategy, balancedTurns } from './balanced-defense.js';
import { decideV12DiHu } from './kong.js';

declare const __YUQUE_STAGING_V142__: boolean;

export type RoomBotPengPlan = NonNullable<ReturnType<typeof balancedTurns.reaction>['plan']>;

export const defaultRoomBotVersion = practiceStrategy.version;
const base = { name: '雨雀V1.0.1', strategy: practiceStrategy };
const advanced: {
  name: string;
  turns: ReturnType<typeof yuque142Turns> & { diHu: typeof decideV12DiHu };
} = {
  name: '雨雀V1.3.1',
  turns: { ...balancedTurns, diHu: decideV12DiHu },
};
const strategies = new Map<string, typeof base | typeof advanced>([
  [defaultRoomBotVersion, base],
  [balancedStrategy.version, advanced],
  [
    yuque142Version,
    {
      name: '雨雀V1.4.2',
      turns: { ...yuque142Turns(), diHu: decideV12DiHu },
    },
  ],
]);

export function getRoomBot(version: string): typeof base | typeof advanced | undefined {
  return strategies.get(version);
}

export function roomBotOptions(mode?: string) {
  let versions: string[];
  if (mode === 'v142') versions = [yuque142Version, balancedStrategy.version];
  else if (mode === 'only') versions = [balancedStrategy.version];
  else if (mode === 'off') versions = [defaultRoomBotVersion];
  else {
    versions = [defaultRoomBotVersion, balancedStrategy.version];
    if (typeof __YUQUE_STAGING_V142__ !== 'undefined' && __YUQUE_STAGING_V142__)
      versions.push(yuque142Version);
  }
  return versions.map((version) => ({ version, name: strategies.get(version)!.name }));
}
