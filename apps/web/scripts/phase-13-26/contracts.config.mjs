import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';
export default defineConfig({
  test: { include:['scripts/phase-13-26/contracts.test.mjs'] },
  resolve:{alias:{'@':resolve('src')}}
});
