# 033 measurements (LOCAL, mocked services)

Generated from the JSON next to this file. Virtual times come from the simulated clock; local times are this workstation. Nothing here is a CBE, Telegram, Mistral, Cloudflare or VPS measurement.

## Mixed providers, 100 customers and bursts (outbox 50/50, CBE retrieval mocked, every 5th CBE retrieval fails once)

| Scenario | CBE / Telebirr customers | Allocated | Injected CBE failures | Telebirr paid before CBE retries | Telebirr claim→invitation p50/p95/max (virtual s) | CBE claim→invitation p50/p95/max (virtual s) | Duplicate allocations per credit | Verifying after invitation | Peak RSS MB |
|---|---|---|---|---|---|---|---|---|---|
| 033 mix 5% CBE, 100 customers | 5 / 95 | 100 | 1 | 95 | 0 / 8 / 12 | 0 / 75 / 75 | 1 | 0 | 120 |
| 033 mix 10% CBE, 100 customers | 10 / 90 | 100 | 2 | 90 | 0 / 7 / 12 | 0 / 75 / 75 | 1 | 0 | 134 |
| 033 mix 25% CBE, 100 customers | 25 / 75 | 100 | 5 | 75 | 0 / 7 / 11 | 0 / 72 / 75 | 1 | 0 | 142 |
| 033 mix 50% CBE, 100 customers | 50 / 50 | 100 | 10 | 50 | 0 / 6 / 10 | 0 / 73 / 75 | 1 | 0 | 148 |
| 033 mix 100% CBE, 100 customers | 100 / 0 | 100 | 20 | 0 | - | 0 / 75 / 77 | 1 | 0 | 144 |
| 033 mix 0% CBE, 100 customers | 0 / 100 | 100 | 0 | 100 | 0 / 8 / 14 | - | 1 | 0 | 147 |
| 033 burst 10, 25% CBE | 3 / 7 | 10 | 1 | 0 | 62 / 63 / 63 | 63 / 63 / 63 | 1 | 0 | 145 |
| 033 burst 25, 25% CBE | 7 / 18 | 25 | 1 | 0 | 65 / 67 / 67 | 67 / 68 / 68 | 1 | 0 | 147 |
| 033 burst 50, 25% CBE | 13 / 37 | 50 | 2 | 0 | 71 / 74 / 74 | 73 / 75 / 75 | 1 | 0 | 150 |
| 033 burst 100, 25% CBE | 25 / 75 | 100 | 5 | 0 | 81 / 87 / 88 | 84 / 90 / 90 | 1 | 0 | 152 |

## 3,000 registrations, 1,800 paying (30 per minute) over a simulated hour

| CBE share | Paying | Allocated | Injected CBE failures | Final CBE failures | Duplicate allocations / entitlements | Statements per cron tick p50/p95/max | Local wall s | Peak RSS MB |
|---|---|---|---|---|---|---|---|---|
| 5% | 1800 | 1800 | 30 | 0 | 1 / 1 | 13 / 13 / 13 | 98 | 366 |
| 10% | 1800 | 1800 | 60 | 0 | 1 / 1 | 13 / 13 / 13 | 110 | 370 |
| 25% | 1800 | 1800 | 150 | 0 | 1 / 1 | 13 / 13 / 13 | 106 | 375 |
| 50% | 1800 | 1800 | 300 | 0 | 1 / 1 | 13 / 13 / 13 | 99 | 386 |
| 100% | 1800 | 1800 | 600 | 0 | 1 / 1 | 13 / 13 / 13 | 101 | 389 |
| 0% | 1800 | 1800 | 0 | 0 | 1 / 1 | 13 / 13 / 13 | 89 | 387 |

## 033E: telebirr + screenshots while one CBE retrieval hangs

```json
{
 "kind": "measured-local",
 "scenario": "033E: telebirr + screenshots while one CBE retrieval hangs",
 "telebirrClaims": 20,
 "allocatedWhileCbeHung": 20,
 "cbeRetrievalStillInProgress": 1,
 "localMs": 187
}
```

## 033D telebirr: 100 SMS, 50 simultaneous claims, same-reference race

```json
{
 "kind": "measured-local",
 "scenario": "033D telebirr: 100 SMS, 50 simultaneous claims, same-reference race",
 "claimsBeforeSmsLocalMs": 26,
 "smsUploadTwoBatchesLocalMs": 13,
 "smsExtractionLocalMs": 137,
 "claimsAfterSmsLocalMs": 42,
 "telebirrCredits": 101,
 "allocations": 49,
 "raceLoserAllocations": 0,
 "duplicateAllocationsPerCredit": 1,
 "contestedReferenceClaims": 2,
 "contestedReferenceStatuses": [
  {
   "status": "rejected",
   "review_reason": "competing_claim"
  },
  {
   "status": "rejected",
   "review_reason": "competing_claim"
  }
 ],
 "distinctStatements": 62,
 "unindexedScansOnPaymentTables": []
}
```

## CBE browser: per-receipt (pre-033) vs persistent pool at 1/2/4 (12 receipts at once, mock site, modeled 2 s API delay)

| Configuration | Wall ms | Receipts / min | Latency incl. queue p50/p95/max ms | Browser starts | Peak contexts | Chromium extra memory MB (peak) | Node CPU ms |
|---|---|---|---|---|---|---|---|
| per_receipt (pre-033), 1 slot | 35986 | 20 | 18357 / 35986 / 35986 | 12 | 1 | 180 | 1703 |
| persistent pool, CBE_RETRIEVAL_CONCURRENCY=1 | 25792 | 28 | 12963 / 25792 / 25792 | 1 | 1 | 189 | 484 |
| persistent pool, CBE_RETRIEVAL_CONCURRENCY=2 | 13018 | 55 | 6585 / 13018 / 13018 | 1 | 2 | 253 | 375 |
| persistent pool, CBE_RETRIEVAL_CONCURRENCY=4 | 6709 | 107 | 4509 / 6709 / 6709 | 1 | 4 | 378 | 500 |
