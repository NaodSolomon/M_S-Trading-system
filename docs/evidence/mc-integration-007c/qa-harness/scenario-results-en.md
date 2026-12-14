# Interactive receipt QA — scenario results (en)

Fictional fixtures in an isolated in-memory Worker with mock Telegram; not genuine payment verification. Expected labels stay in the restricted report.

| Fixture | Type | Lang | Price | Provider | Principal | Reference | Status | Customer correction | Events sched/accepted | Claim end state | Actual decision | Grants | Result | Reader ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 0c19a427 | pdf | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | DUPLICATE | 1 | PASS | 1082 |
| 139a2376 | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | no reference on the receipt | 1/1 | no claim | NEED_INFORMATION | 0 | PASS | 14050 |
| 373ea615 | pdf | en | 3,300.00 ETB | UNSUPPORTED | 3,298.80 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | WRONG_AMOUNT | 0 | PASS | 400 |
| 4878987b | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | ACCEPT | 1 | PASS | 1777 |
| 584d7bef | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | REFERENCE_MISMATCH | 0 | PASS | 2084 |
| 5b5ed519 | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 3686 |
| 688bd5e2 | pdf | en | 3,000.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | review | OVERPAYMENT_REVIEW | 0 | PASS | 345 |
| 7be36965 | pdf | en | 3,300.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | WRONG_AMOUNT | 0 | PASS | 450 |
| 864cdb63 | pdf | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | ACCEPT | 1 | PASS | 2230 |
| 874bd14e | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 3192 |
| 93503218 | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | failed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | FAILED | 0 | PASS | 3192 |
| a2c1556b | pdf | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | AMOUNT_MISMATCH | 0 | PASS | 345 |
| ada2f70b | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | PENDING_THEN_ACCEPT | 1 | PASS | 3605 |
| ce2382db | pdf | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | approved | PENDING_THEN_ACCEPT | 1 | PASS | 416 |
| d9d9bb0a | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 2/1 | approved | ACCEPT_ONCE | 1 | PASS | 3270 |
| e3ef244d | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/1 | rejected | AMOUNT_MISMATCH | 0 | PASS | 3203 |
| e4c49f2e | png | en | 3,000.00 ETB | UNSUPPORTED | 3,000.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 1/0 | rejected | UNTRUSTED_EVENT | 0 | PASS | 3184 |
| ead5cbd9 | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | PENDING_THEN_REJECT | 0 | PASS | 2999 |
| f47827b5 | png | en | 3,300.00 ETB | UNSUPPORTED | 3,300.00 ETB | not extracted | completed | printed reference rejected by production normalization; QA encoding typed; reference typed | 0/0 | rejected | WRONG_RECEIVER | 0 | PASS | 1949 |

19/19 scenarios matched the restricted expected outcome.
