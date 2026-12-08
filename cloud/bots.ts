import { botTurnDue, paused, tickBots } from '../apps/server/src/table.js';
import { LEASE_MS } from './store.js';
import type { CloudRoom, CloudStore } from './store.js';
import { measure, metric, stagingMetrics } from '../apps/server/src/staging-metrics.js';

export type ScheduleBots = (room: CloudRoom, online: Set<string>) => void;
export const BOT_RECOVERY_MS = 400;

export function scheduleBots(
  store: CloudStore,
  ctx: Pick<ExecutionContext, 'waitUntil'>,
): ScheduleBots {
  return (room, online) => {
    const due = botTurnDue(room);
    if (due === undefined || paused(room, online)) return;
    ctx.waitUntil(
      measure('scheduler', 'waitUntil', () => runBots(store, room, due)).catch((error: unknown) => {
        console.error(
          'Cloud bot advance failed',
          !stagingMetrics && error instanceof Error ? error.message : 'unknown',
        );
      }),
    );
  };
}

async function runBots(store: CloudStore, initial: CloudRoom, due: number) {
  const { id, secret } = initial;
  let { epoch } = initial;
  const until = Date.now() + LEASE_MS;
  // The committed deadline is also recoverable by regular room synchronization.
  for (let attempt = 0; attempt < 8 && due <= until && Date.now() < until; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, due - Date.now())));
    const loaded = await store.botContext(id);
    if (
      !loaded ||
      loaded.room.secret !== secret ||
      loaded.room.epoch !== epoch ||
      botTurnDue(loaded.room) !== due
    )
      return;
    const { room, record, online } = loaded;
    if (!tickBots(room, online, Date.now(), 'waitUntil')) return;
    if (!(await store.saveClock(room, record.version, true))) continue;
    if (due > 0) metric('bot-save', { overdueMs: Date.now() - due });
    const next = botTurnDue(room);
    if (next === undefined) return;
    due = next;
    epoch = room.epoch;
  }
}
