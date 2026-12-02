// 建置腳本：node scripts/build.mjs [all|cli|web|electron|fixtures]
import * as esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const r = (...p) => join(root, ...p);
const alias = { 'iconv-lite': r('src/core/iconvShim.ts') };
const common = {
  bundle: true,
  alias,
  legalComments: 'none',
  loader: { '.png': 'dataurl' },
  logLevel: 'warning',
  target: ['es2022', 'chrome120', 'safari16', 'node22'],
  define: { 'process.env.NODE_ENV': '"production"' },
};

async function buildCli() {
  await esbuild.build({
    ...common,
    entryPoints: [r('src/cli/dump.ts')],
    platform: 'node',
    format: 'cjs',
    outfile: r('dist/cli/msg-dump.cjs'),
    banner: { js: '#!/usr/bin/env node' },
  });
}

const sha256 = (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;

async function buildWeb() {
  const js = await esbuild.build({
    ...common,
    entryPoints: [r('src/web/main.ts')],
    platform: 'browser',
    format: 'iife',
    minify: true,
    write: false,
  });
  const css = readFileSync(r('src/ui/styles.css'), 'utf8');
  // 確保不會提早結束 <script>
  const script = js.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const csp = [
    "default-src 'none'",
    `script-src ${sha256(script)}`,
    "style-src 'unsafe-inline'",
    'img-src data:',
    "font-src 'none'",
    "connect-src 'none'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join('; ');
  const html = readFileSync(r('src/web/index.html'), 'utf8')
    .replace('%CSP%', csp)
    .replace('%FAVICON%', `data:image/png;base64,${readFileSync(r('build/icon-64.png')).toString('base64')}`)
    .replace('/*%CSS%*/', () => css)
    .replace('/*%JS%*/', () => script);
  mkdirSync(r('dist/web'), { recursive: true });
  writeFileSync(r('dist/web/msg-viewer.html'), html);
}

/** Electron 頁面的 CSP（meta 與回應標頭共用）。style 需 'unsafe-inline'：srcdoc 信件框架會繼承此政策 */
export const ELECTRON_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'none'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

async function buildElectron() {
  await esbuild.build({
    ...common,
    entryPoints: [r('src/electron/main.ts'), r('src/electron/preload.ts')],
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outdir: r('dist/electron'),
    define: { ...common.define, __APP_CSP__: JSON.stringify(ELECTRON_CSP) },
  });
  await esbuild.build({
    ...common,
    entryPoints: [r('src/electron/renderer/main.ts')],
    platform: 'browser',
    format: 'iife',
    minify: true,
    outfile: r('dist/electron/renderer/renderer.js'),
  });
  writeFileSync(
    r('dist/electron/renderer/index.html'),
    readFileSync(r('src/electron/renderer/index.html'), 'utf8').replace('%CSP%', ELECTRON_CSP),
  );
  copyFileSync(r('src/ui/styles.css'), r('dist/electron/renderer/styles.css'));
}

async function buildFixtures() {
  const out = r('dist/tmp/write-fixtures.mjs');
  await esbuild.build({
    ...common,
    stdin: {
      contents: `import { buildAllFixtures } from './test/helpers/fixtures.ts';
import { writeFileSync, mkdirSync } from 'node:fs';
mkdirSync(process.argv[2], { recursive: true });
for (const [name, bytes] of Object.entries(buildAllFixtures())) writeFileSync(process.argv[2] + '/' + name, bytes);`,
      resolveDir: root,
      loader: 'ts',
    },
    platform: 'node',
    format: 'esm',
    outfile: out,
  });
  const { execFileSync } = await import('node:child_process');
  execFileSync(process.execPath, [out, r('test/fixtures')], { stdio: 'inherit' });
  rmSync(r('dist/tmp'), { recursive: true, force: true });
}

const target = process.argv[2] ?? 'all';
const tasks = { cli: buildCli, web: buildWeb, electron: buildElectron, fixtures: buildFixtures };
if (target === 'all') {
  await Promise.all([buildCli(), buildWeb(), buildElectron()]);
} else if (tasks[target]) {
  await tasks[target]();
} else {
  console.error(`unknown target: ${target}`);
  process.exit(2);
}
