// MC-SUPPORT-DASHBOARD-FINAL-STABILITY-032: the 031 fictional demo world plus the 032 additions (110 more same-amount SMS, delivery
// states, scene cases) as a local dashboard at http://localhost:8032. Run: npm run demo:032. Ctrl+C to stop; run again to reset.
import { it } from 'vitest';
import { serveDemo } from '../manual-cbe-031/serve.ts';
import { seed032 } from './seed032.ts';

it('serves the 032 demo dashboard until stopped', { timeout: 24 * 3_600_000 }, () => serveDemo('032', Number(process.env.DEMO_PORT || 8032), seed032));
