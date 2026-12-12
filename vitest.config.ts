import { defineConfig } from 'vitest/config';
import { stuck } from './test/timeouts.ts';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['test/setup.ts'],
    // Vitest's own 5 s and 10 s, longer on a slower system (Windows) and on a CI runner (`stuck`).
    testTimeout: stuck(5_000),
    hookTimeout: stuck(10_000),
  },
});
