import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const outdir = 'dist';
rmSync(outdir, { recursive: true, force: true });
mkdirSync(outdir, { recursive: true });
cpSync('public', outdir, { recursive: true });

const common = {
  bundle: true,
  target: 'chrome120',
  sourcemap: watch ? 'inline' : false,
  minify: !watch,
  jsx: 'automatic',
  jsxImportSource: 'preact',
  logLevel: 'info',
  legalComments: 'none',
};

const builds = [
  // service worker (ES module)
  { ...common, entryPoints: { background: 'src/background/index.ts' }, outdir, format: 'esm' },
  // extension pages
  { ...common, entryPoints: { sidepanel: 'src/sidepanel/main.tsx', options: 'src/options/main.tsx' }, outdir, format: 'esm', splitting: true, chunkNames: 'chunks/[name]-[hash]' },
  // content-world page helpers injected with chrome.scripting (must be IIFE)
  { ...common, entryPoints: { 'content/dom-agent': 'src/content/dom-agent.ts' }, outdir, format: 'iife' },
];

if (watch) {
  for (const b of builds) (await esbuild.context(b)).watch();
} else {
  await Promise.all(builds.map((b) => esbuild.build(b)));
}
