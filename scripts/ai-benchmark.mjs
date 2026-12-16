import {
  existsSync,
  mkdirSync,
  readFileSync,
  appendFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  truncateSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import console from 'node:console';
import { Buffer } from 'node:buffer';
import { pathToFileURL, URL } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { once } from 'node:events';
import { simulate, assignment, strategies } from './ai-simulation.mjs';

const ratio = (n, d) => (d ? n / d : null);
const t95 = [
  0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16,
  2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052,
  2.048, 2.045, 2.042,
];
export function interval(groups, mean, denom) {
  const n = groups.length;
  if (n < 2) return null;
  const residuals = groups.reduce((sum, [score, weight]) => sum + (score - mean * weight) ** 2, 0);
  const df = n - 1;
  const width =
    ((t95[df] ?? (df < 60 ? 2.042 : df < 120 ? 2 : 1.98)) * Math.sqrt((n / (n - 1)) * residuals)) /
    denom;
  return [mean - width, mean + width];
}
export function allSeatAssignments(layout) {
  const [first, second, other, duplicate] = layout ?? [];
  if (layout?.length === 4 && new Set(layout).size === 4)
    return layout.flatMap((a) =>
      layout
        .filter((b) => b !== a)
        .flatMap((b) =>
          layout
            .filter((c) => c !== a && c !== b)
            .map((c) => [a, b, c, layout.find((d) => d !== a && d !== b && d !== c)]),
        ),
    );
  if (!first || other !== duplicate || new Set([first, second, other]).size !== 3)
    throw Error(
      '--all-seats expects two singleton strategies followed by two identical strategies',
    );
  return [0, 1, 2, 3].flatMap((a) =>
    [0, 1, 2, 3]
      .filter((b) => a !== b)
      .map((b) =>
        Array.from({ length: 4 }, (_, i) => (i === a ? first : i === b ? second : other)),
      ),
  );
}
function summarizePairs(rows) {
  const groups = new Map();
  for (const {
    seed,
    pairSeats: [a, b],
    pairedHands: pairs,
  } of rows) {
    const first = pairs.reduce((n, p) => n + p[0], 0);
    const second = pairs.reduce((n, p) => n + p[1], 0);
    for (const key of ['all', `first@${a}`, `second@${b}`, `${a}:${b}`]) {
      if (!groups.has(key)) groups.set(key, new Map());
      const seeds = groups.get(key);
      const sum = seeds.get(seed) ?? [0, 0, 0];
      sum[0] += first;
      sum[1] += second;
      sum[2] += pairs.length;
      seeds.set(seed, sum);
    }
  }
  return Object.fromEntries(
    [...groups].map(([key, seeds]) => {
      const sums = [...seeds.values()];
      const [first, second, hands] = sums.reduce(
        ([a, b, n], [x, y, h]) => [a + x, b + y, n + h],
        [0, 0, 0],
      );
      const delta = (first - second) / hands;
      return [
        key,
        {
          hands,
          seeds: seeds.size,
          firstPerHand: first / hands,
          secondPerHand: second / hands,
          delta,
          ci: interval(
            sums.map(([a, b, n]) => [a - b, n]),
            delta,
            hands,
          ),
        },
      ];
    }),
  );
}
export function summarize(rows) {
  const groups = new Map();
  const ok = rows.filter((r) => !r.error);
  for (const r of ok)
    r.stats.forEach((s, i) => {
      for (const key of [r.seats[i], r.seats[i] + '@' + i]) {
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ s, seed: r.seed });
      }
    });
  const result = {};
  for (const [key, items] of groups) {
    const total = {},
      maps = {},
      seeds = new Map();
    for (const { s, seed } of items) {
      const bucket = seeds.get(seed) ?? [0, 0, 0];
      bucket[0] += s.net;
      bucket[1] += s.hands;
      bucket[2]++;
      seeds.set(seed, bucket);
      for (const [k, v] of Object.entries(s)) {
        if (typeof v === 'number') total[k] = (total[k] ?? 0) + v;
        else {
          const map = (maps[k] ??= {});
          for (const [label, n] of Object.entries(v)) map[label] = (map[label] ?? 0) + n;
        }
      }
    }
    const n = total.hands,
      m = items.length,
      net = total.net / n,
      matchNet = total.net / m;
    function percentile(p) {
      let count = 0;
      for (const [us, c] of Object.entries(maps.latencyUs).sort(
        ([a], [b]) => Number(a) - Number(b),
      )) {
        count += c;
        if (count >= p * total.calls) return Number(us) / 1000;
      }
      return null;
    }
    const rates = Object.fromEntries(
      [
        'wins',
        'selfDraw',
        'discardWins',
        'discharges',
        'peng',
        'mingGang',
        'anGang',
        'buGang',
        'diHu',
        'structReady',
        'legalReady',
      ].map((k) => [k, total[k] / n]),
    );
    result[key] = {
      seatHands: n,
      netTotal: total.net,
      seatMatches: m,
      seeds: seeds.size,
      netPerHand: net,
      netPerMatch: matchNet,
      sdHand:
        n > 1 ? Math.sqrt(Math.max(0, (total.netSquares - total.net ** 2 / n) / (n - 1))) : null,
      sdMatch:
        m > 1
          ? Math.sqrt(items.reduce((a, { s }) => a + (s.net - matchNet) ** 2, 0) / (m - 1))
          : null,
      ciHand: interval([...seeds.values()], net, n),
      ciMatch: interval(
        [...seeds.values()].map(([v, , w]) => [v, w]),
        matchNet,
        m,
      ),
      rates,
      firstStructuralTurn: ratio(total.structTurn, total.structReady),
      firstLegalTurn: ratio(total.legalTurn, total.legalReady),
      firstEffective: ratio(total.firstEffective, total.structReady),
      drawRate: ratio(total.draws, n),
      drawStructuralRate: ratio(total.drawReady, total.draws),
      drawLegalRate: ratio(total.drawLegal, total.draws),
      patternShares: Object.fromEntries(
        Object.entries(maps.patterns).map(([k, v]) => [k, ratio(v, total.wins)]),
      ),
      meanDiscardLoss: ratio(total.discardLoss, total.discharges),
      robLoss: total.robLoss,
      specialLoss: maps.specialLoss,
      stages: maps.stages,
      meanEffectiveByStage: Object.fromEntries(
        Object.entries(maps.stages).map(([k, v]) => [k, maps.effectiveByStage[k] / v]),
      ),
      calls: total.calls,
      meanMs: total.ms / total.calls,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      p99Ms: percentile(0.99),
      maxMs: items.reduce((max, { s }) => Math.max(max, s.maxMs), 0),
      fallbacks: total.fallbacks,
      ...(maps.defense && { defense: maps.defense }),
      ...(maps.kongDetails && { kongDetails: maps.kongDetails }),
      ...(maps.pengDetails && {
        meanWinIncome: ratio(total.winIncome, total.wins),
        wins: total.wins,
        winIncome: total.winIncome,
        patternCounts: maps.patterns,
        patternIncome: maps.patternIncome,
        specialIncome: maps.specialIncome,
        specialCount: maps.specialCount,
        pengDetails: maps.pengDetails,
      }),
    };
  }
  const hands = ok.reduce((a, r) => a + r.hands, 0),
    seconds = ok.reduce((a, r) => a + r.ms, 0) / 1000;
  return {
    attempted: rows.length,
    seeds: new Set(ok.map((r) => r.seed)).size,
    seedRange: ok.length ? [ok[0].seed, ok.at(-1).seed] : null,
    netTotal: ok.reduce((n, r) => n + r.stats.reduce((sum, s) => sum + s.net, 0), 0),
    illegal: rows.filter((r) => r.illegal).length,
    ...(rows.at(-1)?.elapsedMs !== undefined && {
      wallSeconds: rows.at(-1).elapsedMs / 1000,
      wallHandsPerSecond: ratio(hands * 1000, rows.at(-1).elapsedMs),
    }),
    matches: ok.length,
    hands,
    seconds,
    handsPerSecond: ratio(hands, seconds),
    exceptions: rows
      .filter((r) => r.error)
      .map(({ seed, seats, error, index }) => ({ seed, seats, error, index })),
    fallbacks: rows.reduce((n, r) => n + r.fallbackEvents.length, 0),
    ...(ok[0]?.pairedHands && { paired: summarizePairs(ok) }),
    strategies: result,
  };
}

// The simulator rejects matches longer than 512 hands. Even the longest legal
// preceding blocks cannot cross the target before the last block in this wave.
export const attackBatchSize = (remaining, jobs, completed = 0) =>
  completed % 4
    ? 4 - (completed % 4)
    : Math.min(jobs, 4 * Math.ceil(Math.max(0, remaining) / (4 * 512)));
async function main() {
  const { values: o } = parseArgs({
    options: Object.fromEntries([
      ...[
        'schedule',
        'matches',
        'hands',
        'seed',
        'candidate',
        'baseline',
        'seats',
        'out',
        'start',
        'step-limit',
        'min-seeds',
        'jobs',
      ].map((k) => [k, { type: 'string' }]),
      ...[
        'rotate-seats',
        'first-hand',
        'debug',
        'resume',
        'help',
        'evaluation',
        'all-seats',
        'kong-metrics',
        'defense-metrics',
        'attack-schedule',
        'attack-holdout',
      ].map((k) => [k, { type: 'boolean' }]),
    ]),
  });
  if (o.help) {
    console.log(
      'npm run ai:benchmark -- [--matches N | --hands N] [--seed UINT32] [--rotate-seats] [--start INDEX] [--candidate AI --baseline AI | --seats AI,AI,AI,AI] [--out FILE.json] [--resume] [--debug] [--step-limit N] [--evaluation --min-seeds N --jobs N] [--first-hand] [--all-seats] [--kong-metrics]',
    );
    console.log(
      'AI: ' +
        [...strategies.keys()].join(', ') +
        '. --hands completes the match and seat cycle. V1.4: --attack-schedule with --schedule. V1.4 / AI_OFFENSE: --attack-holdout with --hands. Details: docs/ai-benchmark.md',
    );
    return;
  }
  function integer(k, fallback, min = 0) {
    const n = Number(o[k] ?? fallback);
    if (!Number.isSafeInteger(n) || n < min) throw Error('Invalid --' + k);
    return n;
  }
  if (o.matches && o.hands) throw Error('Choose --matches or --hands');
  const count = integer('matches', 10, 1),
    target = integer('hands', 0, o.hands ? 1 : 0);
  const seed = integer('seed', 12345),
    start = integer('start', 0);
  const candidate = o.candidate ?? 'AI_V1_0_1',
    baseline = o.baseline ?? 'LegacyAI',
    rotate = !!o['rotate-seats'],
    stepLimit = integer('step-limit', 3000, 1);
  const layout = o.seats?.split(',');
  const minimum = integer('min-seeds', 0);
  const jobs = integer('jobs', 1, 1);
  const layouts = o['all-seats'] ? allSeatAssignments(layout) : undefined;
  const schedule = o.schedule && JSON.parse(readFileSync(o.schedule, 'utf8'));
  if (
    schedule &&
    (!o.evaluation ||
      !Array.isArray(schedule) ||
      schedule.length !== count ||
      target ||
      !schedule.every(
        (r) =>
          Number.isInteger(r.seed) &&
          r.seed >= 0 &&
          r.seed <= 0xffffffff &&
          r.seats?.length === 4 &&
          r.seats.every((s) => strategies.has(s)),
      ))
  )
    throw Error('Invalid frozen schedule');
  if (o['attack-schedule'] && !schedule)
    throw Error('Attack evaluation requires a frozen schedule');
  if (
    o['attack-holdout'] &&
    (!target ||
      !o.evaluation ||
      !rotate ||
      minimum ||
      schedule ||
      layout ||
      jobs % 4 ||
      (!candidate.startsWith('AI_V1_4_') && !candidate.startsWith('AI_OFFENSE_')))
  )
    throw Error('Invalid attack holdout block configuration');
  if (o['first-hand'] && (!o.evaluation || !o.matches || !rotate || layout || schedule || minimum))
    throw Error(
      '--first-hand requires --evaluation --matches N --rotate-seats and a normal two-policy layout',
    );
  const block = layouts?.length ?? 4;
  if (
    (o['defense-metrics'] || minimum || jobs > 1 || layouts || o['kong-metrics']) &&
    !o.evaluation
  )
    throw Error('Use --evaluation with --min-seeds or --jobs');
  if (
    o.evaluation &&
    (!rotate ||
      start ||
      (!target && count % block) ||
      (minimum && !target) ||
      (jobs > 1 && (o.debug || jobs % 4)))
  )
    throw Error(
      'Evaluation requires rotation from index zero, full cycles, and parallel jobs in multiples of four without --debug',
    );
  if (layout && layout.length !== 4) throw Error('Specify four AI names in --seats');
  for (const name of layout ?? [candidate, baseline])
    if (!strategies.has(name)) throw Error('Unknown AI ' + name);
  const out = resolve(o.out ?? 'data/ai-benchmark/results.json'),
    log = out + '.jsonl',
    meta = out + '.config.json';
  mkdirSync(dirname(out), { recursive: true });
  const config = {
    schema: 1,
    ...(o['first-hand'] && { firstHandOnly: true }),
    ...(schedule && { schedule }),
    ...(o['attack-schedule'] && { attackSchedule: true }),
    ...(o['attack-holdout'] && { attackHoldout: true }),
    seed,
    start,
    candidate,
    baseline,
    layout,
    rotate,
    stepLimit,
    debug: !!o.debug,
    ...(o['defense-metrics'] && { defenseMetrics: true }),
    ...(layouts && { seatConfigurations: block }),
    ...(o['kong-metrics'] && { kongMetrics: true }),
    ...(o.evaluation && { evaluation: true, minimum, jobs }),
  };
  const lock = out + '.lock';
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  const workers = [];
  try {
    let rows = [];
    if (existsSync(meta) || existsSync(log) || existsSync(out)) {
      if (!o.resume || readFileSync(meta, 'utf8') !== JSON.stringify(config))
        throw Error('Output exists. Choose a new path or resume matching settings');
      let journal = existsSync(log) ? readFileSync(log, 'utf8') : '';
      if (journal && !journal.endsWith('\n')) {
        const end = journal.lastIndexOf('\n') + 1;
        writeFileSync(log + '.partial-' + Date.now(), journal.slice(end), { flag: 'wx' });
        journal = journal.slice(0, end);
        truncateSync(log, Buffer.byteLength(journal));
      }
      rows = journal
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((s) => JSON.parse(s));
    } else {
      writeFileSync(meta, JSON.stringify(config), { flag: 'wx' });
      writeFileSync(log, '', { flag: 'wx' });
    }
    let hands = rows.reduce((n, r) => n + (r.hands ?? 0), 0);
    if (o.evaluation && rows.some((r) => r.error || r.fallbackEvents.length))
      throw Error(
        'Evaluation contains an anomaly; preserve it and use a new output and seed after review',
      );
    const priorElapsed = rows.at(-1)?.elapsedMs ?? 0;
    const begin = performance.now();
    for (let j = 0; jobs > 1 && j < jobs; j++) workers.push(new Worker(new URL(import.meta.url)));
    while (
      target
        ? hands < target ||
          rows.length < minimum * block ||
          (rotate && (start + rows.length) % block !== 0)
        : rows.length < count
    ) {
      const needed = target
        ? rows.length < minimum * block
          ? minimum * block - rows.length
          : block - (rows.length % block)
        : count - rows.length;
      const window = o['attack-holdout']
        ? attackBatchSize(target - hands, jobs, rows.length)
        : Math.min(jobs, needed);
      const batch = await Promise.all(
        Array.from({ length: window }, async (_, offset) => {
          const index = start + rows.length + offset;
          const matchSeed =
            schedule?.[index].seed ?? seed + (rotate ? Math.floor(index / block) : index);
          if (matchSeed > 0xffffffff) throw Error('Seed overflow');
          const seats =
            schedule?.[index].seats ??
            (layouts
              ? layouts[index % block]
              : layout
                ? Array.from(
                    { length: 4 },
                    (_, s) => layout[(s - (rotate ? index % 4 : 0) + 4) % 4],
                  )
                : assignment(candidate, baseline, index, rotate));
          const options = {
            seed: matchSeed,
            seats,
            mouthMetrics: !!schedule && !o['attack-schedule'],
            attackEvaluation: !!o['attack-schedule'] || !!o['attack-holdout'],
            stepLimit,
            debug: o.debug,
            evaluation: o.evaluation,
            firstHandOnly: config.firstHandOnly,
            kongMetrics: o['kong-metrics'],
            defenseMetrics: o['defense-metrics'],
            paired: layouts && (block === 24 ? layout : layout.slice(0, 2)),
          };
          if (!workers.length)
            return simulate({
              ...options,
              onTrace: (e) => appendFileSync(out + '.trace.jsonl', JSON.stringify(e) + '\n'),
            });
          try {
            const worker = workers[offset];
            const response = once(worker, 'message');
            worker.postMessage(options);
            return (await response)[0];
          } catch (error) {
            return {
              seed: matchSeed,
              seats,
              versions: seats.map((s) => strategies.get(s).version),
              error: String(error.stack ?? error),
              fallbackEvents: [],
            };
          }
        }),
      );
      let failed = false;
      for (const row of batch) {
        row.index = start + rows.length;
        if (o.evaluation) row.elapsedMs = priorElapsed + performance.now() - begin;
        if (row.error) {
          failed = true;
          row.snapshot = out + '.error-' + row.index + '.json';
          writeFileSync(row.snapshot, JSON.stringify(row, null, 2));
          delete row.state;
          delete row.history;
        }
        if (row.changes) {
          const file = log + '.changes/' + row.index + '.jsonl';
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, row.changes.map((c) => JSON.stringify(c) + '\n').join(''));
          row.changeCount = row.changes.length;
          delete row.changes;
        }
        appendFileSync(log, JSON.stringify(row) + '\n');
        rows.push(row);
        hands += row.hands ?? 0;
        if (rows.length % 10 === 0 || row.error)
          console.log(
            rows.length +
              ' attempts, ' +
              hands +
              ' hands, ' +
              Math.round((performance.now() - begin) / 1000) +
              's',
          );
      }
      if (failed && (target || o.evaluation)) break;
    }
    const summary = summarize(rows);
    writeFileSync(out + '.tmp', JSON.stringify({ config, ...summary }, null, 2));
    renameSync(out + '.tmp', out);
    console.table(
      Object.fromEntries(
        Object.entries(summary.strategies)
          .filter(([k]) => !k.includes('@'))
          .map(([k, v]) => [
            k,
            {
              hands: v.seatHands,
              net: v.netPerHand,
              ci: v.ciHand?.map((x) => x.toFixed(2)).join(' .. '),
              win: v.rates.wins,
              meanMs: v.meanMs,
            },
          ]),
      ),
    );
    console.log(
      summary.matches +
        ' matches, ' +
        hands +
        ' hands, ' +
        summary.exceptions.length +
        ' errors, ' +
        summary.fallbacks +
        ' fallbacks. ' +
        out,
    );
    if (summary.exceptions.length || summary.fallbacks) process.exitCode = 1;
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    unlinkSync(lock);
  }
}
if (!isMainThread) parentPort.on('message', (options) => parentPort.postMessage(simulate(options)));
else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
