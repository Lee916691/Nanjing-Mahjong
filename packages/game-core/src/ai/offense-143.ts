import type { evaluateDiscards } from './discard.js';
import type { AiObservation } from './observation.js';
import { routes } from './peng-routes.js';

type Candidate = ReturnType<typeof evaluateDiscards>[number];

export function withinLookaheadBudget(rows: readonly Pick<Candidate, 'effectiveFaceCount'>[]) {
  return rows.length <= 4 && rows.reduce((n, c) => n + c.effectiveFaceCount, 0) <= 36;
}

// Keep the widest live representative of each target among the cuts omitted by C.
// The discarded tile stays in knownCounts, so it cannot be drawn again.
export function routeCandidates(o: AiObservation, rows: readonly Candidate[], minimum: number) {
  const best = new Map<string, { row: Candidate; width: number }>();
  for (const row of rows) {
    if (row.shanten !== 1 || !row.effectiveTileCount || row.effectiveTileCount >= minimum) continue;
    const hand = o.hand.filter((t) => t.id !== row.tileId);
    for (const route of routes({ ...o, hand, legalDiscards: [], passHu: false })) {
      if (route.shanten !== 1) continue;
      let width = 0;
      for (const { index, unknown } of row.effectiveFaces) {
        if (route.improving & (1 << index)) width += unknown;
      }
      if (width > (best.get(route.name)?.width ?? 0)) best.set(route.name, { row, width });
    }
  }
  const selected = new Set([...best.values()].map(({ row }) => row));
  return rows.filter((row) => selected.has(row));
}
