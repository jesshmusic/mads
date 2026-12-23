import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// A Free build (MADS_EDITION=free), or a copy without the pro folder, gets no Pro screens (src/proUi.ts).
const src = (file: string) => fileURLToPath(new URL('src/' + file, import.meta.url));
const pro = process.env.MADS_EDITION !== 'free' && fs.existsSync(src('pro/index.tsx')) ? src('pro/index.tsx') : src('noPro.ts');
// The broker serves dist/ from 127.0.0.1 with a strict CSP; build output must not need inline scripts.
export default defineConfig({ plugins: [react()], resolve: { alias: { '#pro': pro } }, build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, modulePreload: { polyfill: false } } });
