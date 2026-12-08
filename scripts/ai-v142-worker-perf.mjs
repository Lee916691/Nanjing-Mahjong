// Single-room acceptance through the real Worker and disposable, in-memory D1. No remote URL/binding.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { Miniflare } from 'miniflare';
import { build } from 'esbuild';
const out = process.argv[2] ?? 'data/ai-benchmark/v142-sites';
const origin = 'http://local-mahjong.invalid';
const config = JSON.parse(await readFile('wrangler.json', 'utf8'));
const built = await build({
  entryPoints: [config.main],
  bundle: true,
  minify: true,
  write: false,
  platform: 'neutral',
  format: 'esm',
  target: 'es2022',
  external: ['node:*'],
  conditions: ['workerd', 'worker', 'browser'],
  define: { __YUQUE_STAGING_V142__: 'true', __YUQUE_STAGING_PERF__: 'true' },
});
function quant(values) {
  if (!values.length) return { n: 0 };
  const xs = [...values].sort((a, b) => a - b);
  const q = (p) => +xs[Math.ceil(xs.length * p) - 1].toFixed(2);
  return { n: xs.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}
async function test(version) {
  const requests = {},
    decisions = [],
    lateSave = [],
    d1 = [],
    errors = [];
  const worker = new Miniflare({
    host: '127.0.0.1',
    modules: true,
    script: built.outputFiles[0].text,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    d1Databases: ['DB'],
    d1Persist: false,
    handleRuntimeStdio(stdout, stderr) {
      for (const stream of [stdout, stderr])
        createInterface({ input: stream }).on('line', (line) => {
          if (line.includes('Cloud bot advance failed')) errors.push('background advance failed');
          const idx = line.indexOf('{');
          if (idx < 0) return;
          let m;
          try {
            m = JSON.parse(line.slice(idx));
          } catch {
            return;
          }
          if (m.source !== 'yuque-staging') return;
          if (m.ok === false || m.fallback) errors.push(m.event);
          if (m.event === 'decision' && m.version === version) decisions.push(m.stage);
          if (m.event === 'bot-save') lateSave.push(m.overdueMs);
          if (m.event === 'd1' && m.operation === 'poll') d1.push(m.wallMs);
        });
    },
  });
  try {
    const db = await worker.getD1Database('DB');
    const sql = await readFile('drizzle/0000_ordinary_harry_osborn.sql', 'utf8');
    await db.batch(sql.split('--> statement-breakpoint').map((x) => db.prepare(x.trim())));
    const peer = randomUUID();
    let cookie = '',
      roomId;
    async function post(path, body = {}) {
      const t = performance.now();
      const r = await worker.dispatchFetch(origin + '/api/' + path, {
        method: 'POST',
        headers: {
          Origin: origin,
          'Content-Type': 'application/json',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify({ ...body, peer }),
      });
      if (path === 'session') {
        cookie = r.headers.get('set-cookie')?.split(';')[0];
        assert.ok(cookie);
      }
      const b = await r.json();
      assert.equal(r.status, 200, b.error?.code);
      assert.notEqual(b.ack?.ok, false, b.ack?.error?.code);
      (requests[body.event ?? path] ??= []).push(performance.now() - t);
      return b;
    }
    const cmd = async (event, fields = {}) =>
      (await post('command', { event, command: { commandId: randomUUID(), roomId, ...fields } }))
        .state;
    await post('session');
    await post('connect');
    roomId = (await cmd('room:create', { name: '本地验收' })).id;
    await cmd('room:fill-bots', { botVersion: version });
    let state = await cmd('room:ready', { ready: true });
    const started = performance.now(),
      discards = new Set();
    let views = 0;
    while (discards.size < 30) {
      assert.ok(performance.now() - started < 150000, 'no progress before timeout');
      assert.equal(state.id, roomId);
      assert.equal(state.status, 'playing');
      assert.equal(state.paused, false);
      views++;
      assert.deepEqual(
        state.players.slice(1).map((p) => p.botVersion),
        Array(3).fill(version),
      );
      assert.ok(state.players.slice(1).every((p) => !p.hand));
      assert.equal(
        state.players.reduce((a, p) => a + p.score, 0),
        4000,
      );
      for (const e of state.tableEvents)
        if (e.type === 'tile-discarded' && e.seat !== state.self) discards.add(e.id);
      if (discards.size >= 30) break;
      const actions = state.actions.choices,
        a =
          ['hu', 'pass', 'discard'].map((k) => actions.find((x) => x.kind === k)).find(Boolean) ??
          actions[0];
      if (a) state = await cmd('game:action', { token: a.token });
      else if (state.nextHandToken)
        state = await cmd('room:next-ready', { token: state.nextHandToken });
      else {
        await sleep(160);
        state = (await post('poll')).state;
      }
    }
    const elapsedMs = performance.now() - started;
    await cmd('room:end');
    await cmd('room:leave');
    assert.deepEqual(errors, []);
    assert.ok(decisions.includes('discard-turn'), 'missing decision diagnostics');
    assert.ok(lateSave.length && d1.length, 'missing D1/scheduler diagnostics');
    return {
      version,
      botDiscards: discards.size,
      views,
      elapsedMs,
      decisions: decisions.length,
      errors,
      requestMs: Object.fromEntries(Object.entries(requests).map(([key, v]) => [key, quant(v)])),
      deadlineToBackgroundSaveMs: quant(lateSave),
      d1PollAwaitMs: quant(d1),
    };
  } finally {
    await worker.dispose();
  }
}
await mkdir(out, { recursive: true });
for (const version of ['1.3.1', '1.4.2']) {
  const report = await test(version);
  await writeFile(`${out}/room-${version}.json`, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify(report) + '\n');
}
