import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Builds into dist/ IN PLACE (never deletes the folder): Chrome derives an unpacked extension's ID
 * from its folder path, and all agent data (memory, files, settings, logs) is keyed by that ID.
 * Keep loading from the same dist/ and click "reload" after building — data is preserved.
 */
const watch = process.argv.includes('--watch');
const outdir = 'dist';
mkdirSync(outdir, { recursive: true });
cpSync('public', outdir, { recursive: true });
// only stale code-split chunks need cleaning; everything else is overwritten
rmSync(join(outdir, 'chunks'), { recursive: true, force: true });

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
  const files = readdirSync(outdir, { recursive: true }).filter((f) => statSync(join(outdir, f)).isFile());
  console.log(`dist/ ready (${files.length} files). In chrome://extensions click ↻ on DSC to update — data is kept.`);
}
