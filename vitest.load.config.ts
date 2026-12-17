import { defineConfig } from 'vitest/config';

// MC-FINAL-CAMPAIGN-LOAD-TEST-029: the campaign load harness, outside the regular suite (`npm run load:campaign`).
export default defineConfig({
  test: { include: ['tests/load/**/*.load.ts'], environment: 'node', fileParallelism: false, testTimeout: 1_800_000 },
});
