import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const minify = process.argv.includes('--minify');

const result = await build({
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  platform: 'browser',
  outfile: path.join(root, 'game.js'),
  nodePaths: [path.join(here, 'node_modules')],
  minify,
  legalComments: 'none',
  logLevel: 'info',
  metafile: true,
});

const out = Object.values(result.metafile.outputs)[0];
console.log(`Built game.js: ${(out.bytes / 1024).toFixed(1)} kB`);
