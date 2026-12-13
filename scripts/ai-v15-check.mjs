// Fixed commands only. Each stage must build its actual entry point before review.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';

const [mode, arm] = process.argv.slice(2);
assert.ok(['check', 'regression'].includes(mode) && /^[BCDEFG]$/.test(arm));
const core = 'packages/game-core',
  npm =
    process.env.npm_execpath ??
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const run = (...args) => {
  process.stdout.write(`\n> node ${args.join(' ')}\n`);
  execFileSync(process.execPath, args, {
    stdio: 'inherit',
    env: { ...process.env, npm_config_audit: 'false', npm_config_update_notifier: 'false' },
  });
};
const tests = globSync(`${core}/test/v15-*.test.ts`)
  .map((f) => f.replaceAll('\\', '/'))
  .sort();
const src = globSync(`${core}/src/ai/v15/*.ts`);
for (const letter of 'bcdefg'.slice(0, 'BCDEFG'.indexOf(arm) + 1)) {
  assert.ok(existsSync(`${core}/src/ai/v15/${letter}.ts`), `Missing stage ${letter}`);
  assert.ok(
    tests.some((t) => t.startsWith(`${core}/test/v15-${letter}`)),
    `Missing tests for stage ${letter}`,
  );
}
run('node_modules/typescript/bin/tsc', '-p', core + '/tsconfig.json');
run('node_modules/typescript/bin/tsc', '-p', core + '/tsconfig.typecheck.json');
run('node_modules/vitest/vitest.mjs', 'run', ...tests);
const files = [...src, ...tests];
if (mode === 'regression')
  files.push(
    ...globSync([
      'scripts/ai-v15*.mjs',
      'scripts/ai-diagnostic-a*.mjs',
      'scripts/ai-simulation.mjs',
      'packages/game-core/src/ai/diagnostic-a.ts',
      'packages/game-core/test/diagnostic-a.test.ts',
    ]),
  );
run('node_modules/eslint/bin/eslint.js', ...files);
run(
  'node_modules/prettier/bin/prettier.cjs',
  '--check',
  ...files,
  'docs/yuque-v1.5-plan.md',
  'docs/implementation-status.md',
);
for (const letter of 'BCDEFG'.slice(0, 'BCDEFG'.indexOf(arm) + 1)) {
  const entry = await import(`../packages/game-core/dist/ai/v15/${letter.toLowerCase()}.js`);
  assert.equal(typeof entry.extend, 'function');
  if (letter === 'B') assert.equal(typeof entry.minimal, 'function');
}
if (mode === 'regression') {
  run(npm, 'test');
  for (const cmd of ['typecheck', 'build', 'format:check', 'ai:diagnostic-a']) run(npm, 'run', cmd);
}
process.stdout.write(`Passed: ${mode} ${arm}\n`);
