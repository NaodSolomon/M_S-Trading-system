# MC-AUDIT-001: new audited dataset, case by case (sanitized)

Fictional fixtures only. Provider and reference are never extracted on this set by design (fictional names, hyphenated references), so every case ends in manual entry; the table shows what happens to the other fields. Times are from this laptop.

| Case | Layout | Size | KB | OCR passes | Pass times (ms) | Production total (ms) | Amount | Status | Reference correct in OCR text | Losses after OCR |
|---|---|---|---|---|---|---|---|---|---|---|
| 0c19a427 | PDF, text layer | 2 p | 27 | 0 | - | 473 | exact | exact | yes | - |
| 139a2376 | screenshot, label/value rows | 916x1717 | 1242 | 5 | 1391 / 1255 / 1263 / 1330 / 1206 | 6930 | exact | exact | not printed | - |
| 373ea615 | PDF, text layer | 2 p | 13 | 0 | - | 366 | exact | exact | yes | - |
| 4878987b | screenshot, label/value rows | 916x1717 | 963 | 5 | 899 / 922 / 1007 / 1049 / 942 | 5432 | exact | exact | NO (1 char) | reference: B (OCR_MODEL_LIMITATION) |
| 584d7bef | screenshot, label/value rows | 916x1717 | 1000 | 5 | 988 / 1124 / 1225 / 1179 / 1156 | 6364 | exact | exact | yes | - |
| 5b5ed519 | screenshot, message-style sentence | 916x1717 | 1481 | 5 | 1982 / 1850 / 1982 / 1956 / 2035 | 11047 | missing | missing | NO (1 char) | amount: E (AMOUNT_PARSER); status: E (STATUS_PARSER); reference: B (OCR_MODEL_LIMITATION) |
| 688bd5e2 | PDF, text layer | 1 p | 13 | 0 | - | 446 | exact | exact | yes | - |
| 7be36965 | PDF, text layer | 2 p | 3 | 0 | - | 447 | exact | exact | yes | - |
| 864cdb63 | PDF, image only (scanned) | 1 p | 159 | 2 | 1183 / 1027 | 2727 | exact | exact | yes | - |
| 874bd14e | screenshot, message-style sentence | 916x1717 | 1435 | 5 | 1982 / 1715 / 1830 / 1755 / 1805 | 9370 | exact | missing | yes | status: E (STATUS_PARSER) |
| 93503218 | screenshot, message-style sentence | 916x1717 | 1495 | 5 | 1756 / 1794 / 1890 / 1858 / 1651 | 8595 | missing | exact | yes | amount: E (AMOUNT_PARSER) |
| a2c1556b | PDF, text layer | 1 p | 27 | 0 | - | 412 | exact | exact | yes | - |
| ada2f70b | screenshot, message-style sentence | 916x1717 | 1523 | 5 | 1908 / 1918 / 2098 / 1958 / 1876 | 9749 | missing | missing | yes | amount: E (AMOUNT_PARSER); status: E (STATUS_PARSER) |
| ce2382db | PDF, text layer | 1 p | 13 | 0 | - | 409 | exact | exact | yes | - |
| d9d9bb0a | screenshot, message-style sentence | 916x1717 | 1526 | 5 | 1557 / 1552 / 1542 / 1488 / 1491 | 7537 | missing | exact | yes | amount: E (AMOUNT_PARSER) |
| e3ef244d | screenshot, message-style sentence | 916x1717 | 1115 | 5 | 1660 / 1632 / 1672 / 1648 / 1555 | 10010 | missing | exact | yes | amount: E (AMOUNT_PARSER) |
| e4c49f2e | screenshot, message-style sentence | 916x1717 | 1408 | 5 | 1818 / 1695 / 1787 / 1829 / 1783 | 9922 | exact | missing | yes | status: E (STATUS_PARSER) |
| ead5cbd9 | screenshot, message-style sentence | 916x1717 | 1461 | 5 | 1573 / 1612 / 2051 / 1827 / 1591 | 8568 | missing | exact | yes | amount: E (AMOUNT_PARSER) |
| f47827b5 | screenshot, label/value rows | 916x1717 | 985 | 5 | 1084 / 963 / 1142 / 1173 / 1216 | 6292 | exact | exact | yes | - |
