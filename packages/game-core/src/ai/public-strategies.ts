import { yuque142Turns, yuque142Version, yuque15Turns, yuque15Version } from './offense.js';
import { practiceStrategy } from './strategy.js';
import { balancedStrategy, balancedTurns } from './balanced-defense.js';
import { decideV12DiHu } from './kong.js';
import { yuque151Turns, yuque20Version } from './yuque-151.js';

export type RoomBotPengPlan = NonNullable<ReturnType<typeof balancedTurns.reaction>['plan']>;

export const defaultRoomBotVersion = yuque20Version;
export const roomBotName = '雨雀';
const base = { name: '雨雀V1.0.1', strategy: practiceStrategy };
const advanced: {
  name: string;
  turns: ReturnType<typeof yuque15Turns> & { diHu: typeof decideV12DiHu };
} = {
  name: '雨雀V1.3.1',
  turns: { ...balancedTurns, diHu: decideV12DiHu },
};
const strategies = new Map<string, typeof base | typeof advanced>([
  [practiceStrategy.version, base],
  [balancedStrategy.version, advanced],
  [
    yuque142Version,
    {
      name: '雨雀V1.4.2',
      turns: { ...yuque142Turns(), diHu: decideV12DiHu },
    },
  ],
  [
    yuque15Version,
    {
      name: '雨雀V1.5',
      turns: { ...yuque15Turns(), diHu: decideV12DiHu },
    },
  ],
  [yuque20Version, { name: '雨雀V2.0', turns: yuque151Turns }],
]);

export function getRoomBot(version: string): typeof base | typeof advanced | undefined {
  return strategies.get(version);
}

export function roomBotOptions() {
  return [{ version: defaultRoomBotVersion, name: roomBotName }];
}
