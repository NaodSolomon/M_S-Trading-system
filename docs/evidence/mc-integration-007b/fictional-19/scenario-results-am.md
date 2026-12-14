# Interactive receipt QA — scenario results (am)

Fictional fixtures in an isolated in-memory Worker with mock Telegram; not genuine payment verification. Expected labels stay in the restricted report.

| Fixture | Type | Lang | Price | Provider | Principal | Reference | Status | Customer correction | Events sched/accepted | Claim end state | Actual decision | Grants | Result | Reader ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0c19a427 | pdf | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | DUPLICATE | 1 | PASS | 842 |
| 139a2376 | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | no reference on the receipt | 1/1 | no claim | NEED_INFORMATION | 0 | PASS | 1495 |
| 373ea615 | pdf | am | 3,300.00 ETB | UNSUPPORTED | 3,298.80 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | WRONG_AMOUNT | 0 | PASS | 397 |
| 4878987b | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | ACCEPT | 1 | PASS | 857 |
| 584d7bef | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | REFERENCE_MISMATCH | 0 | PASS | 1024 |
| 5b5ed519 | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 1719 |
| 688bd5e2 | pdf | am | 3,000.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | review | OVERPAYMENT_REVIEW | 0 | PASS | 358 |
| 7be36965 | pdf | am | 3,300.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | WRONG_AMOUNT | 0 | PASS | 348 |
| 864cdb63 | pdf | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | ACCEPT | 1 | PASS | 1196 |
| 874bd14e | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 1533 |
| 93503218 | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | failed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | FAILED | 0 | PASS | 1479 |
| a2c1556b | pdf | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | AMOUNT_MISMATCH | 0 | PASS | 359 |
| ada2f70b | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | PENDING_THEN_ACCEPT | 1 | PASS | 1810 |
| ce2382db | pdf | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | PENDING_THEN_ACCEPT | 1 | PASS | 368 |
| d9d9bb0a | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 2/1 | approved | ACCEPT_ONCE | 1 | PASS | 1564 |
| e3ef244d | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | AMOUNT_MISMATCH | 0 | PASS | 1542 |
| e4c49f2e | png | am | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/0 | rejected | UNTRUSTED_EVENT | 0 | PASS | 1523 |
| ead5cbd9 | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 1509 |
| f47827b5 | png | am | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | WRONG_RECEIVER | 0 | PASS | 933 |

19/19 scenarios matched the restricted expected outcome.
