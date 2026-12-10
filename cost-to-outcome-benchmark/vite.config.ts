import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src/ui'),
  plugins: [react()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/ui'),
    emptyOutDir: true,
  },
  server: {
    port: 5178,
    proxy: {
      '/api/benchmark': 'http://127.0.0.1:8791',
    },
  },
});
