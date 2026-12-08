// Builds the phone app's web assets into android/app/src/main/assets:
//   web/            the web UI (public/), plus js/local-api.js, the bundled in-app API
//   schema.sql      the database schema, which the native code applies on startup
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCHEMA } from '../src/db.js';
import { ARTWORK_SCHEMA } from '../src/artwork.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const assets = path.join(root, 'android/app/src/main/assets');
const web = path.join(assets, 'web');
const shim = (f) => path.join(root, 'mobile/shims', f);

export async function buildMobile({ outDir = assets, quiet = false } = {}) {
  const webDir = path.join(outDir, 'web');
  fs.rmSync(webDir, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'public'), webDir, { recursive: true });

  // The local API must be in place before the app script runs (module scripts run in order).
  const indexFile = path.join(webDir, 'index.html');
  const index = fs.readFileSync(indexFile, 'utf8');
  const tag = '<script type="module" src="/js/main.js"></script>';
  if (!index.includes(tag)) throw new Error('index.html: main.js script tag not found');
  fs.writeFileSync(indexFile, index.replace(tag, `<script type="module" src="/js/local-api.js"></script>\n  ${tag}`));

  await build({
    entryPoints: [path.join(root, 'mobile/local-api.js')],
    outfile: path.join(webDir, 'js/local-api.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['chrome80'],
    minify: false,
    legalComments: 'none',
    logLevel: quiet ? 'warning' : 'info',
    alias: {
      express: shim('express.js'),
      multer: shim('multer.js'),
      'node:crypto': shim('node-crypto.js'),
      'node:sqlite': shim('empty.js'),
      'node:fs': shim('empty.js'),
      'node:path': shim('empty.js'),
    },
  });

  fs.writeFileSync(path.join(outDir, 'schema.sql'), `${SCHEMA}\n${ARTWORK_SCHEMA}\n`);
  return { webDir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildMobile();
  console.log(`Phone app assets written to ${path.relative(root, assets)}`);
}
