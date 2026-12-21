import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  test: {
    include: ['scripts/phase-13-19/audit.test.mjs'],
    testTimeout: 120000,
    hookTimeout: 30000,
  },
  resolve: { alias: { '@': resolve('src') } },
});
