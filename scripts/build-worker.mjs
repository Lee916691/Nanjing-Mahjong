import { build } from 'esbuild';
import { mkdir, cp, writeFile, readFile } from 'node:fs/promises';
import { env } from 'node:process';
const hosting = JSON.parse(await readFile('.openai/hosting.json', 'utf8'));
const stagingMetrics = env.NANMA_STAGING_METRICS === '1';
const staging142 = env.NANMA_STAGING_V142 === '1';
if (
  (stagingMetrics || staging142) &&
  hosting.project_id !== 'appgprj_6b16b7ec58a48191a871e5d95bf26f3f'
) {
  throw new Error('Staging-only builds require the nanma-staging project manifest');
}
await mkdir('dist/server', { recursive: true });
await build({
  entryPoints: ['cloud/worker.ts'],
  outfile: 'dist/server/index.js',
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  external: ['node:*'],
  conditions: ['workerd', 'worker', 'browser'],
  minify: true,
  define: {
    __YUQUE_STAGING_V142__: JSON.stringify(staging142),
    __YUQUE_STAGING_PERF__: JSON.stringify(stagingMetrics),
  },
});
await cp('apps/web/dist', 'dist/client', { recursive: true });
await mkdir('dist/.openai', { recursive: true });
await cp('.openai/hosting.json', 'dist/.openai/hosting.json');
await cp('drizzle', 'dist/.openai/drizzle', { recursive: true });
const config = JSON.parse(await readFile('wrangler.json', 'utf8'));
config.main = 'index.js';
config.assets.directory = '../client';
config.d1_databases[0].migrations_dir = '../.openai/drizzle';
await writeFile('dist/server/wrangler.json', JSON.stringify(config, null, 2) + '\n');
