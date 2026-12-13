// Loaded via --import in the benchmark's main thread and all of its workers.
import process from 'node:process';
import assert from 'node:assert/strict';
import { yuque142Turns } from '../packages/game-core/dist/ai/offense.js';
import { registerV15 } from './ai-simulation.mjs';

export async function loadV15(arm) {
  assert.ok(/^[MBCDEFG]$/.test(arm));
  const stages = 'BCDEFG';
  let turns = yuque142Turns();
  for (const letter of arm === 'M' ? 'B' : stages.slice(0, stages.indexOf(arm) + 1)) {
    const entry = await import(`../packages/game-core/dist/ai/v15/${letter.toLowerCase()}.js`);
    turns = arm === 'M' ? entry.minimal(turns) : entry.extend(turns);
  }
  return 'DEFG'.includes(arm) ? simulatorTurns(turns) : turns;
}

// The simulator's optional peng histograms expect the legacy pass.value scale.
// Keep D's joint claim estimates available separately, outside the policy chain.
export function simulatorTurns(turns) {
  return {
    ...turns,
    reaction(...args) {
      const result = turns.reaction(...args);
      if (result.analysis?.strategy !== 'D') return result;
      const { analysis, ...decision } = result;
      return { ...decision, v15Analysis: analysis };
    },
  };
}
const arm = process.env.YUQUE_V15_ARM;
if (arm) registerV15(arm, await loadV15(arm));
