import * as esbuild from 'esbuild';
import { readdirSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const out = '.test-build';
mkdirSync(out, { recursive: true });
const files = readdirSync('tests').filter((f) => f.endsWith('.test.ts'));
await esbuild.build({ entryPoints: files.map((f) => `tests/${f}`), outdir: out, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'warning', outExtension: { '.js': '.mjs' } });
const r = spawnSync(process.execPath, ['--test', ...files.map((f) => `${out}/${f.replace(/\.ts$/, '.mjs')}`)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
