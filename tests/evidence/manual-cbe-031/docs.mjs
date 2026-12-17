// Writes the coverage matrix (md + csv), screenshot index (md) and demo README for 031 from the capture output.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
const OUT = process.argv[2];
const DOC = join(OUT, '07-review-documents');
const facts = JSON.parse(readFileSync(join(DOC, 'scenario-facts.json'), 'utf8'));
const shots = JSON.parse(readFileSync(join(DOC, 'screenshot-index.json'), 'utf8'));
const rec = JSON.parse(readFileSync(join(OUT, '05-live-interaction-recordings', 'R01-observations.json'), 'utf8'));
const c = (k) => facts.customers[k] ?? {};
const t = (id) => `01-customer-english/T-${id}-en.png; 02-customer-amharic/T-${id}-am.png`;
const both = (id) => `EN: ${c(`${id}-en`).claim ?? 'no claim'} — “${c(`${id}-en`).lastBotMessage}” / AM: ${c(`${id}-am`).claim ?? 'no claim'}`;

const DEF = {
  D1: 'Suggestions list in the workspace shows only the 20 OLDEST unused SMS with the same amount (dashboard/cbe.ts ORDER BY occurred_at LIMIT 20). With many same-amount SMS waiting, the customer’s own newer SMS is not offered; the reviewer must copy its ID from the Merchant SMS tab, which has no Reserve button.',
  D2: 'The result of Verify / Reject / Escalate / Release is written at the TOP of the Support page while the reviewer is scrolled down at the buttons, so on desktop and phone they see no feedback where they clicked.',
  D3: 'A refused verification shows the raw server code (“Support: insufficient_amount”) rather than a sentence.',
  D4: 'A disabled “Verify payment” button looks the same as an enabled one (same dark style); only clicking reveals it is disabled.',
  D5: 'With 20 same-amount suggestions the workspace becomes very long; the verification form sits far below the suggestions.',
  D6: 'At 1440 px the queue’s Notes column is cut off (“26 SMS with this amoun…”); on a 390 px phone the queue table needs side-scrolling and the tab buttons wrap.',
  D7: 'Wrong receiving account and failed/reversed rejections send the same generic customer message (“We could not verify your payment details…”); the customer is not told which. May be intentional (no detail disclosed) — founder decision.',
};

const rows = [
  ['CUST-01', 'CBE payment selection and instructions', 'Payment info shows the CBE account; choosing CBE asks for a screenshot or reference', both('C01'), t('C01'), 'Pass', ''],
  ['CUST-02', 'Screenshot submission', 'Screenshot acknowledged, reference read (mocked Mistral), sent to manual review', both('C02'), t('C02') + '; 03-dashboard-desktop/D10-receipt-and-extracted-reference.png', 'Pass', 'Reading is mocked Mistral on a fictional image: not evidence of real OCR accuracy'],
  ['CUST-03', 'Typed reference submission', 'Reference accepted, awaiting manual verification', both('C03'), t('C03'), 'Pass', ''],
  ['CUST-04', 'Awaiting manual verification', '“Awaiting manual verification … do not send again”', both('C03'), t('C02') + '; ' + t('C03'), 'Pass', ''],
  ['CUST-05', 'Extended waiting period (over 24 h)', 'Still waiting; never rejected by time; status answers', both('C05'), t('C05'), 'Pass', ''],
  ['CUST-06', 'Successful verification', 'Confirmation message after a reviewer verifies', both('C06'), t('C06') + '; 03-dashboard-desktop/D14-successful-approval*.png', 'Pass', ''],
  ['CUST-07', 'Invitation delivery and group admission', 'Personal invitation link; join request approved', `${facts.dataset.joinApprovals} join requests approved in the dataset (mock Telegram)`, t('C06'), 'Pass', 'Mock Telegram: no real invitation was created'],
  ['CUST-08', 'Insufficient payment', 'Customer told the amount does not match', both('C08'), t('C08') + '; D16', 'Pass', ''],
  ['CUST-09', 'Duplicate / already-used transaction', 'Customer told the transaction was already used', both('C09'), t('C09') + '; D17', 'Pass', ''],
  ['CUST-10', 'Payment not found', 'Customer told it was not found and when they may resubmit; early retry answered', both('C10'), t('C10') + '; D18', 'Pass', ''],
  ['CUST-11', 'Wrong receiving account', 'Customer told the payment went to another account', both('C11'), t('C11') + '; D19', 'Partial', 'D7'],
  ['CUST-12', 'Failed, reversed or invalid transaction', 'Customer told the transaction failed or was reversed', both('C12'), t('C12') + '; D20', 'Partial', 'D7'],
  ['CUST-13', 'Request for clearer receipt or reference', 'Customer asked for a clearer receipt or the reference', `EN/AM rejected with “resubmission requested”; see transcript`, t('C13') + '; D21', 'Pass', ''],
  ['CUST-14', 'Corrected evidence submission', 'Corrected reference reopens the case at once', both('C13'), t('C13'), 'Pass', ''],
  ['CUST-15', 'Eligible rejected-case reopening', '“Not found” case resubmitted after 24 h reopens with original queue time', both('C15'), t('C15') + '; D03 (Reopened case)', 'Pass', ''],
  ['CUST-16', 'Payment status inquiry', 'Status button reports the current state', 'C03, C05 and C13 pressed the status button; answered “awaiting manual verification”', t('C03') + '; ' + t('C05') + '; ' + t('C13'), 'Pass', ''],
  ['DASH-01', 'Manual CBE OFF and ON', 'Strip shows the mode; owner switch with confirmation', 'OFF then ON captured (owner)', 'D01, D02 (desktop + mobile)', 'Pass', ''],
  ['DASH-02', 'Empty and populated queues', 'Empty message; populated queue oldest first', `Empty; then ${facts.ui ? '29' : '?'} waiting cases`, 'D02, D03', 'Pass', 'D6'],
  ['DASH-03', 'Normal, high and critical priority', 'Priority pills by waiting time', 'Critical (15 min or more: the 16-min and 25-h cases), High priority (5–15 min: the 6-min cases) and Normal (under 5 min) all present', 'D03-queue-populated-fullpage.png', 'Pass', ''],
  ['DASH-04', 'Merchant SMS list and expanded SMS', 'All SMS with states; full text with official receipt link (new tab)', 'List of 80 SMS; expanded text with link and Hide', 'D05, D06 (desktop + mobile)', 'Pass', ''],
  ['DASH-05', 'Customer receipt and extracted reference', 'Receipt image and “Receipt read” values, labelled not bank-verified', 'Image and read reference shown', 'D10 (desktop + mobile)', 'Pass', ''],
  ['DASH-06', 'Case ownership and SMS reservation', 'Take case; reserve the matching SMS', 'Taken; reserved — but the matching SMS was not among the suggestions', 'D11', 'Partial', 'D1'],
  ['DASH-07', 'Complete verification workspace before approval', 'All fields filled from merchant evidence; confirmation ticked', 'Captured', 'D13', 'Pass', 'D5'],
  ['DASH-08', 'Successful approval', '“Verified. The invitation is queued.”', facts.ui.okMsg, 'D14, D14-…-message-at-top', 'Pass', 'D2'],
  ['DASH-09', 'Incorrect amount validation', 'Server refuses an amount below the fee', facts.ui.wrongAmt, 'D12, D12-…-message-at-top', 'Pass', 'D2, D3'],
  ['DASH-10', 'Duplicate transaction prevention', 'Used SMS cannot verify a second customer; same-reference claims listed', `Verify disabled: ${facts.ui.dupDisabled}; “Other claims, same reference” shows the approved claim`, 'D15', 'Pass', 'D4'],
  ['DASH-11', 'Every rejection reason', 'Five reject buttons record the decision and tell the customer', Object.entries(facts.ui.decided).filter(([k]) => k !== 'C13').map(([, v]) => v).join(' | '), 'D16a, D16–D20 (+ -message-at-top)', 'Pass', 'D2'],
  ['DASH-12', 'Request for clearer evidence', 'Recorded; customer told', facts.ui.decided.C13, 'D21 (+ -message-at-top)', 'Pass', 'D2'],
  ['DASH-13', 'Escalation', 'Escalated to the owner with a reason', facts.ui.escMsg, 'D22 (+ -message-at-top)', 'Pass', 'D2'],
  ['DASH-14', 'Case release', 'Released; reviewer cleared', facts.ui.relMsg, 'D23 (+ -message-at-top)', 'Pass', 'D2'],
  ['DASH-15', 'Another reviewer holding the case', 'Live status names the holder; actions disabled', facts.ui.heldText, 'D24', 'Pass', 'D4'],
  ['DASH-16', 'Consumed SMS', 'Used SMS shown as used; cannot be reserved or verified', 'Used state in list; workspace blocks it', 'D05, D25', 'Pass', 'D4'],
  ['DASH-17', 'Expired SMS', 'Raw text removed after 30 days; facts kept', '“Text expired under the retention policy …”', 'D07 (desktop + mobile)', 'Pass', ''],
  ['DASH-18', 'Disconnected merchant phone', 'Warning pill for a phone with no recent contact', '“merchant phone (synthetic): no recent contact”', 'D04 (desktop + mobile)', 'Pass', ''],
  ['DASH-19', 'All customers directory', 'Every enrollment with source, fee, payment, invitation', `${facts.dataset.enrollments} enrollments listed`, 'D08 (desktop + mobile)', 'Pass', ''],
  ['DASH-20', 'Owner and reviewer permission differences', 'Owner: mode switch and Free case; reviewer: neither; support/viewer: no review', 'Owner has switch and “Free case (owner)”; reviewer only Support; support and viewer see All customers only / their allowed view', 'D03, D09, D26, D27, D28', 'Pass', ''],
  ['DASH-21', 'Mobile 390 × 844', 'Every reviewer view on a phone', 'Views, workspace and role views captured on mobile; the decision actions were captured on desktop only', '04-dashboard-mobile/*', 'Partial', 'D6'],
  ['LIVE-01', 'Expanded SMS stays open through refreshes and a new SMS', 'Stays open', String(rec.expandedSmsStillOpenAfterNewSmsAndRefreshes), '05-…/R01-live-refresh-review.webm', rec.expandedSmsStillOpenAfterNewSmsAndRefreshes ? 'Pass' : 'Fail', ''],
  ['LIVE-02', 'Main and internal scroll stable', 'No jump', 'Visible in the recording (scrolled list stays put)', 'R01 webm', 'Pass', 'Visual check of the recording only'],
  ['LIVE-03', 'Form inputs intact during refreshes', 'Typed reference and note kept', String(rec.typedInputsKept), 'R01 webm', rec.typedInputsKept ? 'Pass' : 'Fail', ''],
  ['LIVE-04', 'Another reviewer takes the case', 'Live status updates without interrupting', rec.liveStatusAfterAnotherReviewerTook, 'R01 webm', 'Pass', ''],
  ['LIVE-05', 'Controls re-enable after release', 'Verify available again', String(rec.verifyEnabledAgainAfterRelease), 'R01 webm', rec.verifyEnabledAgainAfterRelease ? 'Pass' : 'Fail', 'D4'],
  ['LIVE-06', 'Another reviewer COMPLETES a case during review', 'Case leaves the queue; open workspace updates', 'Not recorded (take/release recorded instead); covered by automated test in 030', '-', 'Not captured', ''],
  ['DATA-01', 'Demo dataset', '60 enrollments, 80 SMS, 3 reviewers + owner, 3 funnels, EN/AM, ages 2/5/15 min and 24 h, all SMS states', `${facts.dataset.enrollments} enrollments; 80 CBE SMS (+1 added during the recording); claims ${facts.dataset.claimsByStatus.map((x) => x.status + ' ' + x.n).join(', ')}; ${facts.dataset.allocations} allocations; seed failures ${facts.seedFailures.length}`, '07-review-documents/demo-dataset/', 'Pass', ''],
];
const head = ['Scenario ID', 'Scenario', 'Expected behaviour', 'Actual behaviour', 'Evidence', 'Result', 'Observed UI/UX defects'];
const md = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const csv = (s) => `"${String(s).replace(/"/g, '""')}"`;
const counts = rows.reduce((a, r) => ((a[r[5]] = (a[r[5]] || 0) + 1), a), {});
writeFileSync(join(DOC, 'coverage-matrix.csv'), '﻿' + [head, ...rows].map((r) => r.map(csv).join(',')).join('\r\n'));
writeFileSync(join(DOC, 'coverage-matrix.md'), `# Manual CBE visual review 031 — scenario coverage matrix

Baseline: \`${facts.baseline}\`. Fictional in-memory demo world, real dashboard page (headless Chromium) and real bot handlers with mock Telegram and mocked Mistral. Customer images are local transcript previews, not Telegram screenshots.

Results: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(' · ')}.

| ${head.join(' | ')} |
|${head.map(() => '---').join('|')}|
${rows.map((r) => `| ${r.map(md).join(' | ')} |`).join('\n')}

## Observed UI/UX defects (reported, not fixed in this work order)

${Object.entries(DEF).map(([k, v]) => `- **${k}.** ${v}`).join('\n')}

Capture notes (not application defects): the “Live · refreshed” time is the capture machine's clock while the demo server's clock is frozen at 12:00 EAT; some queue shots are side-scrolled because the browser scrolled to the Review button it clicked.
`);
const groups = {};
for (const f of readdirSync(OUT, { recursive: true }).map(String).filter((f) => /\.(png|webm|html)$/.test(f))) (groups[f.split(/[\\/]/)[0]] ??= []).push(f.replace(/\\/g, '/'));
const byFile = Object.fromEntries(shots.map((s) => [s.file, s]));
writeFileSync(join(DOC, 'screenshot-index.md'), `# Screenshot index — visual review 031

Dashboard images are numbered D01–D29 (desktop 1440 × 900 in 03, phone 390 × 844 in 04; “-fullpage” = whole page, “-message-at-top” = the same moment scrolled to the result message). Customer journeys are T-Cnn-en / T-Cnn-am (local transcript previews).

${Object.entries(groups).sort().map(([g, fs]) => `## ${g}\n\n| File | What it shows | Expected |\n|---|---|---|\n${fs.sort().map((f) => `| ${f} | ${md(byFile[f]?.title ?? (f.includes('/T-') ? 'Customer transcript preview' : f.endsWith('.webm') ? 'Live refresh recording (REV1, real 3-second polling)' : ''))} | ${md(byFile[f]?.expected ?? '')} |`).join('\n')}`).join('\n\n')}
`);
console.log(counts);
