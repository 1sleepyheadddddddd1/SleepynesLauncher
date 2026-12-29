// Bundles the privileged Electron processes into single CommonJS files.
// Everything except `electron` itself is inlined, so the packaged app ships no node_modules.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron'],
  logLevel: 'warning',
};

const builds = [
  build({ ...common, entryPoints: { index: 'src/main/index.ts' }, outdir: 'out/main' }),
  // Sandboxed preloads may only require('electron'), so the bundle must be self-contained.
  build({ ...common, entryPoints: { index: 'src/preload/index.ts' }, outdir: 'out/preload' }),
];
if (process.argv.includes('--e2e')) {
  builds.push(build({ ...common, entryPoints: { launch: 'tests/e2e/launch.ts' }, outdir: 'out/e2e' }));
}
await Promise.all(builds);
console.log('main + preload bundled');
