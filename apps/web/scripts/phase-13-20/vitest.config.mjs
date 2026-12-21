import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
const original = /masarat1320_(candidate|fixed|reverse_limited|reverse_owner)\?/.test(process.env.TEST_DATABASE_URL ?? '');
export default defineConfig({
  test: {
    include: [original ? 'scripts/phase-13-19/audit.test.mjs' : 'scripts/phase-13-20/audit.test.mjs'],
    testTimeout: 600000,
    hookTimeout: 30000,
  },
  // Preserve the original assertions and isolate their database and log paths.
  plugins: [{ name: 'phase-13-19-local-paths', enforce: 'pre', transform(code, id) {
    if (original && id.endsWith('/phase-13-19/audit.test.mjs')) {
      return code.replaceAll('audit1319', 'audit1320').replaceAll('masarat1319_', 'masarat1320_').replaceAll('55419','55420');
    }
  }}],
  resolve: { alias: { '@': resolve('src') } },
});
