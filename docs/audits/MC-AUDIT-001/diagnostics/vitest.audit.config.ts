// MC-AUDIT-001: runs only the audit reproductions in this folder. `npm test` never picks them up
// (the project config includes tests/**/*.test.ts only).
//   npx vitest run --config docs/audits/MC-AUDIT-001/diagnostics/vitest.audit.config.ts
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: resolve(import.meta.dirname, '../../../..'),
  test: { include: ['docs/audits/MC-AUDIT-001/diagnostics/*.audit.ts'], environment: 'node' },
});
