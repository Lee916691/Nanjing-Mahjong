import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, globSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import process from 'node:process';
import { auditRows, compare, freeze, passedBoth, planFor } from './ai-v15-audit.mjs';

const [mode, arm] = process.argv.slice(2);
assert.ok(['dev', 'calibrate', 'formal'].includes(mode) && /^[EFG]$/.test(arm));
const dir = 'data/ai-benchmark/v15';
const file = (name) => `${dir}/${name}.json`;
const text = (path) => readFileSync(path, 'utf8');
const load = (path) => JSON.parse(text(path));
const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
function save(path, value) {
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n');
  renameSync(path + '.tmp', path);
}
function fingerprint(stage) {
  const hash = createHash('sha256');
  const files = globSync([
    'packages/game-core/src/**/*.ts',
    'packages/game-core/dist/**/*.js',
    'scripts/ai-*.mjs',
    'package.json',
    'package-lock.json',
    'packages/game-core/package.json',
    'tsconfig.base.json',
    'packages/game-core/tsconfig.json',
  ]);
  // F/G can add their own files but must not alter a prior experimental arm.
  for (const path of files.map((f) => f.replaceAll('\\', '/')).sort()) {
    const letter = path.match(/\/ai\/v15\/([fg])[.-]/)?.[1];
    if (letter && letter > stage.toLowerCase()) continue;
    hash
      .update(path + '\0')
      .update(readFileSync(path))
      .update('\0');
  }
  return hash.digest('hex');
}
function journal(log) {
  const contents = text(log);
  assert.ok(!contents || contents.endsWith('\n'), 'Torn journal; check before resuming');
  return contents
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
const basePath = (p) => file(`${p.mode}/${p.arm}-${p.three ? 'three' : 'one'}`);
function runGroup(p) {
  const out = basePath(p),
    log = out + '.jsonl';
  const previous = existsSync(out + '.config.json');
  if (previous) {
    assert.ok(existsSync(log));
    auditRows(journal(log), p, true);
  } else assert.ok(!existsSync(out) && !existsSync(log), 'Journal without metadata');
  const args = [
    '--import',
    './scripts/ai-v15-register.mjs',
    'scripts/ai-benchmark.mjs',
    '--evaluation',
    '--rotate-seats',
    '--jobs',
    String(p.jobs),
    '--matches',
    String(p.blocks * 4),
    '--seed',
    String(p.seed),
    '--candidate',
    p.single,
    '--baseline',
    p.triple,
    '--out',
    out,
  ];
  if (previous) args.push('--resume');
  execFileSync(process.execPath, args, {
    env: { ...process.env, YUQUE_V15_ARM: p.arm },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const result = load(out);
  assert.deepEqual(result.config, load(out + '.config.json'));
  assert.deepEqual(result.config, {
    schema: 1,
    seed: p.seed,
    start: 0,
    candidate: p.single,
    baseline: p.triple,
    rotate: true,
    stepLimit: 3000,
    debug: false,
    evaluation: true,
    minimum: 0,
    jobs: p.jobs,
  });
  const rows = journal(log);
  auditRows(rows, p);
  assert.equal(result.matches, rows.length);
  assert.equal(
    result.hands,
    rows.reduce((n, r) => n + r.hands, 0),
  );
  assert.equal(result.fallbacks + result.illegal + result.exceptions.length, 0);
  return { rows, digest: sha(log) };
}
function verified(name, stage) {
  const r = load(file(`${name}-${stage}`));
  assert.equal(r.status, 'completed');
  assert.equal(r.mode, name);
  assert.equal(r.arm, stage);
  assert.equal(r.sha256, fingerprint(stage), 'Candidate changed after evaluation');
  const plans = groupsFor(name, stage);
  assert.deepEqual(
    r.groups.map((g) => g.plan),
    plans,
  );
  for (const [i, p] of plans.entries()) {
    const log = basePath(p) + '.jsonl';
    assert.equal(sha(log), r.groups[i].journalSha256);
    assert.deepEqual({ ...compare(journal(log), p), journalSha256: sha(log) }, r.groups[i]);
  }
  if (name === 'dev') {
    assert.equal(r.groups.at(-1).diff, r.diff);
    assert.deepEqual(r.groups.at(-1).ci, r.ci);
  }
  const expected = verdict(name, r.groups);
  assert.equal(r.passed, expected.decision, 'Cached verdict disagrees with matches');
  assert.equal(r.summary, expected.summary, 'Cached summary disagrees with matches');
  return r;
}
function validateSelection() {
  let best;
  for (const candidate of 'EFG') {
    const result = verified('dev', candidate);
    if (!best || result.diff > best.diff) best = result;
    if (result.diff >= 2 && result.ci[0] > 0) break;
  }
  assert.equal(arm, best.arm, 'Selection disagrees with development results');
  if (mode === 'formal') verified('calibrate', arm);
}
function groupsFor(name, stage) {
  if (name === 'dev')
    return [...(stage === 'E' ? 'MBCDE' : stage)].map((a) => planFor(name, a, false));
  return [false, true].map((three) => planFor(name, stage, three));
}
function describe(g) {
  const label = g.plan.three ? '3 新 1 旧' : '1 新 3 旧';
  return `${g.plan.arm} ${label} ${g.matches} 将 ${g.hands} 局，净胜 ${g.diff.toFixed(3)} 分/席局，95% 区间 [${g.ci.map((v) => v.toFixed(3)).join('，')}]`;
}
function verdict(mode, groups) {
  const decision = mode === 'formal' ? passedBoth(groups) : undefined;
  const summary =
    groups.map(describe).join('；') +
    '。' +
    (mode === 'formal'
      ? decision
        ? '两组均达到明显优势。'
        : '未证明双阵容均有明显优势。'
      : '非正式评估。') +
    (groups.some((g) => g.performanceRisk) ? '并发 P99 触发性能风险。' : '并发 P99 未触发筛查线。');
  return { decision, summary };
}
function record(report) {
  const path = 'docs/implementation-status.md',
    old = text(path);
  const stamp = `<!-- yuque-v15:${report.sha256} -->`;
  if (old.includes(stamp)) return;
  const i = old.indexOf('\n');
  assert.ok(i > 0 && old.startsWith('# '));
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const line = `\n\n## ${date} 雨雀 V1.5 离线正式赛（${arm}）\n\n${report.summary} 无非法动作、异常或回退。沿用 V1.4.2 正式房间，未发布。详见本机 \`${file('report')}\`，输入 SHA-256：\`${report.sha256}\`。\n\n${stamp}\n`;
  assert.equal(text(path), old);
  writeFileSync(path, old.slice(0, i) + line + old.slice(i));
}
function execute() {
  mkdirSync(`${dir}/${mode}`, { recursive: true });
  const target = file(`${mode}-${arm}`),
    manifest = file(`${mode}-${arm}.freeze`);
  const sha256 = fingerprint(arm),
    plans = groupsFor(mode, arm);
  if (mode !== 'dev') validateSelection();
  if (mode === 'dev' && arm !== 'E') {
    const prev = verified('dev', arm === 'F' ? 'E' : 'F');
    assert.ok(prev.diff < 2 || prev.ci[0] <= 0, 'Development stopping condition already reached');
  }
  if (!existsSync(manifest))
    for (const plan of plans) {
      const path = basePath(plan);
      for (const suffix of ['', '.jsonl', '.config.json'])
        assert.ok(!existsSync(path + suffix), 'Unfrozen prior evidence');
    }
  freeze(manifest, { mode, arm, sha256, plans, node: process.version });
  if (existsSync(target)) {
    const prior = verified(mode, arm);
    if (mode === 'formal') {
      save(file('report'), prior);
      record(prior);
    }
    return;
  }
  const batches = plans.map((p) => {
    assert.equal(fingerprint(arm), sha256);
    save(file('match-progress'), {
      mode,
      arm,
      at: new Date().toISOString(),
      group: p,
      status: 'running',
    });
    const result = runGroup(p);
    assert.equal(fingerprint(arm), sha256, 'Source or build changed during a match');
    return result;
  });
  // Do not compute a decision from partial or selectively filtered holdout data.
  const groups = plans.map((p, i) => {
    assert.equal(sha(basePath(p) + '.jsonl'), batches[i].digest);
    return { ...compare(batches[i].rows, p), journalSha256: batches[i].digest };
  });
  const replays =
    mode === 'dev'
      ? plans.map((p, i) => {
          const replay = JSON.parse(
            execFileSync(process.execPath, ['scripts/ai-v15-probe.mjs', p.arm], {
              encoding: 'utf8',
            }),
          );
          assert.equal(replay.arm, p.arm);
          assert.equal(replay.seed, p.seed);
          assert.equal(replay.hands, batches[i].rows[0].hands);
          assert.equal(replay.forks, replay.cases.length);
          return replay;
        })
      : undefined;
  assert.equal(fingerprint(arm), sha256, 'Source or build changed during replay');
  const { decision, summary } = verdict(mode, groups);
  const report = {
    status: 'completed',
    mode,
    arm,
    at: new Date().toISOString(),
    sha256,
    groups,
    replays,
    summary,
    ...(mode === 'dev' ? { diff: groups.at(-1).diff, ci: groups.at(-1).ci } : {}),
    ...(mode === 'formal' ? { passed: decision } : {}),
  };
  save(target, report);
  if (mode === 'formal') {
    save(file('report'), report);
    record(report);
  }
  save(file('match-progress'), { mode, arm, status: 'completed', at: report.at });
  process.stdout.write(summary + '\n');
}
try {
  execute();
} catch (error) {
  if (existsSync(dir))
    save(file('match-progress'), {
      mode,
      arm,
      status: 'failed',
      at: new Date().toISOString(),
      error: error.message.slice(0, 300),
    });
  throw error;
}
