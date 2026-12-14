// 렌더러(editor, settings)와 preload를 한 프로세스에서 병렬로 묶는다.
// npm 스크립트를 여러 번 중첩 호출할 때 드는 셸 기동 비용을 없애 번들 시간을 수십 ms로 줄인다.

const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, 'renderer', 'bundle');

Promise.all([
  esbuild.build({
    entryPoints: [
      path.join(ROOT, 'src', 'renderer', 'editor.js'),
      path.join(ROOT, 'src', 'renderer', 'settings.js'),
    ],
    bundle: true,
    format: 'iife',
    outdir: OUT_DIR,
    minify: true,
    target: 'chrome130',
    logLevel: 'warning',
  }),
  esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'preload.js')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    external: ['electron'],
    outfile: path.join(OUT_DIR, 'preload.js'),
    minify: true,
    target: 'node22',
    logLevel: 'warning',
  }),
]).catch((err) => {
  console.error(err);
  process.exit(1);
});
