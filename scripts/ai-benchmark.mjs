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
import { pathToFileURL } from 'node:url';
import { simulate, assignment, strategies } from './ai-simulation.mjs';

const ratio = (n, d) => (d ? n / d : null);
const t95 = [
  0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16,
  2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052,
  2.048, 2.045, 2.042,
];
function interval(groups, mean, denom) {
  const n = groups.length;
  if (n < 2) return null;
  const residuals = groups.reduce((sum, [score, weight]) => sum + (score - mean * weight) ** 2, 0);
  const df = n - 1;
  const width =
    ((t95[df] ?? (df < 60 ? 2.042 : df < 120 ? 2 : 1.98)) * Math.sqrt((n / (n - 1)) * residuals)) /
    denom;
  return [mean - width, mean + width];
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
      p95Ms: percentile(0.95),
      p99Ms: percentile(0.99),
      maxMs: Math.max(...items.map(({ s }) => s.maxMs)),
      fallbacks: total.fallbacks,
    };
  }
  const hands = ok.reduce((a, r) => a + r.hands, 0),
    seconds = ok.reduce((a, r) => a + r.ms, 0) / 1000;
  return {
    attempted: rows.length,
    matches: ok.length,
    hands,
    seconds,
    handsPerSecond: ratio(hands, seconds),
    exceptions: rows
      .filter((r) => r.error)
      .map(({ seed, seats, error, index }) => ({ seed, seats, error, index })),
    fallbacks: rows.reduce((n, r) => n + r.fallbackEvents.length, 0),
    strategies: result,
  };
}

function main() {
  const { values: o } = parseArgs({
    options: Object.fromEntries([
      ...[
        'matches',
        'hands',
        'seed',
        'candidate',
        'baseline',
        'seats',
        'out',
        'start',
        'step-limit',
      ].map((k) => [k, { type: 'string' }]),
      ...['rotate-seats', 'debug', 'resume', 'help'].map((k) => [k, { type: 'boolean' }]),
    ]),
  });
  if (o.help) {
    console.log(
      'npm run ai:benchmark -- [--matches N | --hands N] [--seed UINT32] [--rotate-seats] [--start INDEX] [--candidate AI --baseline AI | --seats AI,AI,AI,AI] [--out FILE.json] [--resume] [--debug] [--step-limit N]',
    );
    console.log(
      'AI: ' +
        [...strategies.keys()].join(', ') +
        '. --hands completes the match and seat cycle. Details: docs/ai-benchmark.md',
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
  if (layout && layout.length !== 4) throw Error('Specify four AI names in --seats');
  for (const name of layout ?? [candidate, baseline])
    if (!strategies.has(name)) throw Error('Unknown AI ' + name);
  const out = resolve(o.out ?? 'data/ai-benchmark/results.json'),
    log = out + '.jsonl',
    meta = out + '.config.json';
  mkdirSync(dirname(out), { recursive: true });
  const config = {
    schema: 1,
    seed,
    start,
    candidate,
    baseline,
    layout,
    rotate,
    stepLimit,
    debug: !!o.debug,
  };
  const lock = out + '.lock';
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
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
    const begin = performance.now();
    while (
      target ? hands < target || (rotate && (start + rows.length) % 4 !== 0) : rows.length < count
    ) {
      const index = start + rows.length,
        matchSeed = seed + (rotate ? Math.floor(index / 4) : index);
      if (matchSeed > 0xffffffff) throw Error('Seed overflow');
      const seats = layout
        ? Array.from({ length: 4 }, (_, s) => layout[(s - (rotate ? index % 4 : 0) + 4) % 4])
        : assignment(candidate, baseline, index, rotate);
      const row = simulate({
        seed: matchSeed,
        seats,
        stepLimit,
        debug: o.debug,
        onTrace: (e) => appendFileSync(out + '.trace.jsonl', JSON.stringify(e) + '\n'),
      });
      row.index = index;
      if (row.error) {
        row.snapshot = out + '.error-' + index + '.json';
        writeFileSync(row.snapshot, JSON.stringify(row, null, 2));
        delete row.state;
        delete row.history;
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
      if (row.error && target) break;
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
    unlinkSync(lock);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
