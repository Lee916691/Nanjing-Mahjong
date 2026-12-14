import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { URL, pathToFileURL } from 'node:url';
import process from 'node:process';
import { runSeed, auditMatch } from './ai-143-match.mjs';

export const dir = 'data/ai-benchmark/v143';
export const first = 26143000;
export const target = 30000;
export const groups = ['A', 'B'];
const hash = (data) => createHash('sha256').update(data).digest('hex');
export function fingerprint() {
  const dist = 'packages/game-core/dist/';
  const files = [
    'scripts/ai-143-match.mjs',
    'scripts/ai-143-run.mjs',
    'scripts/ai-v15-register.mjs',
    'scripts/ai-simulation.mjs',
    ...readdirSync(dist, { recursive: true })
      .filter((f) => f.endsWith('.js'))
      .sort()
      .map((f) => dist + f),
  ];
  return hash(JSON.stringify([process.version, files.map((f) => [f, hash(readFileSync(f))])]));
}
function save(path, data) {
  const tmp = path + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, path);
}
export function readBlock(seed, id) {
  const record = JSON.parse(readFileSync(dir + '/' + seed + '.json', 'utf8'));
  assert.equal(record.id, id);
  assert.equal(record.hash, hash(JSON.stringify(record.block)));
  for (const [group, rows] of Object.entries(record.block)) {
    assert.ok(groups.includes(group));
    assert.equal(rows.length, 4);
    rows.forEach((row, i) => auditMatch(row, seed, group, i));
  }
  return record.block;
}
export function countHands(rows) {
  return rows.reduce((n, row) => n + row.hands.length, 0);
}
async function run() {
  mkdirSync(dir, { recursive: true });
  const id = fingerprint();
  const manifest = dir + '/manifest.json';
  if (existsSync(manifest)) assert.equal(JSON.parse(readFileSync(manifest)).id, id);
  else save(manifest, { id, first, target, node: process.version });
  let cursor = first,
    next = first;
  const totals = { A: 0, B: 0 };
  function advance() {
    while (groups.some((g) => totals[g] < target) && existsSync(dir + '/' + cursor + '.json')) {
      const block = readBlock(cursor, id);
      for (const g of groups) if (totals[g] < target) totals[g] += countHands(block[g]);
      cursor++;
    }
    save(dir + '/progress.json', { id, cursor, totals, updated: new Date().toISOString() });
  }
  advance();
  next = cursor;
  const idle = new Set();
  function dispatch() {
    for (const worker of idle) {
      const pending = groups.filter((g) => totals[g] + (next - cursor) * 64 < target);
      if (!pending.length) {
        if (groups.every((g) => totals[g] >= target)) {
          worker.postMessage(null);
          idle.delete(worker);
        }
        continue;
      }
      if (existsSync(dir + '/' + next + '.json')) {
        next++;
        return dispatch();
      }
      idle.delete(worker);
      worker.postMessage({ seed: next++, pending });
    }
  }
  const jobs = Number(process.argv[2] ?? 12);
  assert.ok(Number.isInteger(jobs) && jobs >= 1 && jobs <= 24);
  const workers = Array.from({ length: jobs }, () => new Worker(new URL(import.meta.url)));
  const done = Promise.all(
    workers.map(
      (worker) =>
        new Promise((resolve, reject) => {
          worker.on('error', reject);
          worker.on('exit', (code) => (code ? reject(Error('worker ' + code)) : resolve()));
          worker.on('message', ({ seed, block, error }) => {
            if (error) {
              save(dir + '/' + seed + '.error.json', { seed, id, error });
              reject(Error(error));
              return;
            }
            assert.equal(fingerprint(), id);
            save(dir + '/' + seed + '.json', { id, hash: hash(JSON.stringify(block)), block });
            advance();
            if ((seed - first) % 10 === 0)
              process.stdout.write(JSON.stringify({ seed, cursor, totals }) + '\n');
            idle.add(worker);
            dispatch();
          });
          idle.add(worker);
        }),
    ),
  );
  dispatch();
  await done;
  assert.ok(groups.every((g) => totals[g] >= target));
  process.stdout.write(JSON.stringify(totals) + '\n');
}
if (!isMainThread) {
  parentPort.on('message', (job) => {
    if (!job) return parentPort.close();
    const { seed, pending } = job;
    try {
      parentPort.postMessage({ seed, block: runSeed(seed, pending) });
    } catch (error) {
      parentPort.postMessage({ seed, error: String(error.stack) });
    }
  });
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch((error) => {
    process.stderr.write(String(error.stack));
    process.exit(1);
  });
}
