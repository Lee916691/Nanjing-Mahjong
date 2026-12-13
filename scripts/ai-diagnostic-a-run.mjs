import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const dir = 'data/ai-benchmark/v15-a';
const file = `${dir}/report.json`;
function inputs() {
  const hash = createHash('sha256');
  const files = globSync(['scripts/ai-*.mjs', 'packages/game-core/src/**/*.ts', 'package.json']);
  for (const path of files.map((f) => f.replaceAll('\\', '/')).sort())
    hash
      .update(path + '\0')
      .update(readFileSync(path))
      .update('\0');
  return hash.digest('hex');
}
function buildCore() {
  execFileSync(
    process.execPath,
    [process.env.npm_execpath, 'run', 'build', '-w', '@nanjing-mahjong/game-core'],
    { stdio: 'inherit' },
  );
}
async function evaluate(location) {
  return (await import('./ai-diagnostic-a.mjs')).collect(location);
}

// Invalidate stale evidence even when building or importing the core fails.
export async function runDiagnostic(build = buildCore, run = evaluate) {
  mkdirSync(dir, { recursive: true });
  const location = { phase: 'build' };
  const save = (record) =>
    writeFileSync(
      file,
      JSON.stringify({ ...record, at: new Date().toISOString() }, null, 2) + '\n',
    );
  save({ status: 'running' });
  try {
    writeFileSync(`${dir}/decisions.jsonl`, '');
    const inputSha256 = inputs();
    build();
    location.phase = 'diagnostic';
    const { decisions, ...record } = await run(location);
    if (inputs() !== inputSha256) throw Error('Source changed during replay');
    writeFileSync(`${dir}/decisions.jsonl`, decisions);
    const decisionsSha256 = createHash('sha256').update(decisions).digest('hex');
    save({ status: 'passed', inputSha256, decisionsSha256, ...record });
    process.stdout.write(
      JSON.stringify({ file, cases: record.quotes.length, match: record.match }) + '\n',
    );
  } catch (error) {
    save({ status: 'failed', location, error: error.message.split('\n')[0] });
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await runDiagnostic();
