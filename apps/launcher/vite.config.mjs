import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The fonts' licence requires its text to travel with them, so it goes into the built app too.
const fontLicences = {
  name: 'font-licences',
  apply: 'build',
  generateBundle() {
    for (const file of ['OFL-Chivo.txt', 'OFL-Jersey10.txt']) {
      this.emitFile({ type: 'asset', fileName: `licences/${file}`, source: fs.readFileSync(new URL(`./src/renderer/src/fonts/${file}`, import.meta.url)) });
    }
  },
};

export default defineConfig({
  root: 'src/renderer',
  plugins: [react(), fontLicences],
  // Served from app://launcher/ in production; relative paths keep the bundle location-independent.
  base: './',
  // Nothing is inlined: the CSP only allows fonts from the bundle, so a font turned into a data: address wouldn't load.
  build: { outDir: '../../out/renderer', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
