import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The built files are served by the node itself, from the same origin as its API.
export default defineConfig({
  plugins: [react()],
  server: { fs: { allow: ['../..'] } },
  // Nothing is inlined as a data: address, so the page's policy can stay "own files only".
  build: { outDir: 'dist', assetsInlineLimit: 0, target: 'es2022', chunkSizeWarningLimit: 900 },
});
