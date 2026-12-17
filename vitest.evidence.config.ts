import { defineConfig } from 'vitest/config';

// MC-MANUAL-CBE-VISUAL-REVIEW-031: visual evidence capture and the local demo server, outside the regular suite.
export default defineConfig({
  test: { include: ['tests/evidence/**/*.evidence.ts'], environment: 'node', fileParallelism: false, testTimeout: 1_800_000 },
});
