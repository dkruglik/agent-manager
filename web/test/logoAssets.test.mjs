// Every logo shipped under public/logos is shown for its CLI; a CLI without one gets the "unavailable" glyph.
// Run with: node test/logoAssets.test.mjs  (from web/)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(WEB, 'test', `.logo-assets-${process.pid}.mjs`); // beside node_modules, so react resolves
await build({
  stdin: {
    resolveDir: WEB, loader: 'tsx',
    contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import Logo from './src/components/Logo.tsx';
      export const render = (cli) => renderToStaticMarkup(<Logo cli={cli} />);
    `,
  },
  outfile: out, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', packages: 'external',
});
let render;
try { ({ render } = await import(pathToFileURL(out).href)); } finally { fs.rmSync(out, { force: true }); }

// `files` has a PNG but is drawn as a glyph.
const shipped = fs.readdirSync(path.join(WEB, 'public/logos')).filter((f) => f.endsWith('.png')).map((f) => f.slice(0, -4)).filter((cli) => cli !== 'files');

test('each shipped logo is rendered for its CLI, Cursor and Vibe included', () => {
  assert.ok(shipped.includes('cursor') && shipped.includes('vibe'), shipped.join(' '));
  for (const cli of shipped) assert.match(render(cli), new RegExp(`src="/logos/${cli}\\.png"`), cli);
});

test('a CLI without a shipped logo renders the unavailable glyph and requests no image', () => {
  const html = render('gemini');
  assert.match(html, /gemini \(unavailable\)/);
  assert.doesNotMatch(html, /<img/);
});
