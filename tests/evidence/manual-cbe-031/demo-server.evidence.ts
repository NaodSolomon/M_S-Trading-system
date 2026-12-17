// MC-MANUAL-CBE-VISUAL-REVIEW-031: the fictional demo world as a local dashboard at http://localhost:8031 for the founder to explore.
// Run: npm run demo:031   (always name this file: it serves until stopped). Ctrl+C to stop; run again to reset.
import { it } from 'vitest';
import { serveDemo } from './serve.ts';

it('serves the 031 demo dashboard until stopped', { timeout: 24 * 3_600_000 }, () => serveDemo('031', Number(process.env.DEMO_PORT || 8031)));
