# OCR benchmark: Tesseract versus PaddleOCR (WO-185, WO-192..WO-200)

**No genuine receipt was available.** Every number here comes from synthetic receipts (sets A and S) or from audited fictional LAB BANK / LAB WALLET documents (set B). The numbers show how the pipeline behaves and where it loses fields. They do **not** show how well genuine CBE or telebirr receipts are read. Set C (genuine) is BLOCKED until the founder supplies authorized samples (see "Set C" below).

Files in this folder:

| File | What it holds |
|---|---|
| [summary.json](summary.json) | Per engine and set: accuracy per field, unsafe results, CER/WER, latency, how often PaddleOCR ran, and fallback causes. Machine-readable. |
| [failure-classes.json](failure-classes.json) | Per document: outcome (automatic, avoidable fallback, expected fallback) and the WO-183 pipeline stage that lost the reference. Ids and reason codes only, no receipt text. |
| [by-kind.json](by-kind.json) | The same runs split into native PDF, scanned PDF and image. |
| [../container/](../container/) | The same reader in a 2 vCPU / 4 GB container: memory, CPU, processes, throughput. |

## Datasets (WO-184)

| Set | What | Documents scored | Reference expected? |
|---|---|---|---|
| A | 007B synthetic regression library (R01–R17, P, Q cases): app screenshots, SMS screenshots, native PDFs, QR | 27 (5 more are refused before reading, as designed) | Yes, on 18 (the other 9 have no usable reference, an unreadable page, or two different references) |
| S | 20 synthetic stress cases (`tests/bench/stress.mjs`): Telegram-compressed JPEG at 1280 and 720 px, low resolution, dark mode, SMS sentences, scanned PDF, rotation, O/0 and I/1/L references, failed status, balance trap | 20 | Yes, on all 20 |
| B | Audited fictional dataset `private-qa/ms-trading-v3` (12 PNG, 7 PDF; the held file excluded). Fictional providers and reference formats | 19 | **No.** The formats are not CBE or telebirr, so the production rules correctly refuse them. Only amount and status count |
| C | Genuine CBE / telebirr | 0 | BLOCKED: none supplied |

Ground truth for A and S comes from the generator, which records the text it draws. Ground truth for B comes from the restricted manifest and is read only inside the benchmark; the reader never sees it.

## Evaluation B: the parser on perfect text (WO-185)

OCR is skipped: the generator's exact text goes straight into the structured extractor. This separates parser defects from OCR defects.

| Set | Automatic correct references | Unsafe |
|---|---|---|
| A | 19/27 (18 reachable through OCR: one case has the reference only on page 4, beyond the page limit) | 0 |
| S | 20/20 | 0 |
| B | 0/19 (correct: fictional formats) | 0 |

**On perfect text, the parser loses no reference that a reader should accept.** Every avoidable fallback below is therefore an OCR problem or a deliberate safety hold, not a parser problem. Per-document results: `tests/bench/results/parser-ground-truth.json` (git-ignored, regenerate with `npm run bench:parser`).

## Evaluations A and C: engines through the same 007C pipeline (WO-193, WO-197)

Engines:
- `tesseract-007b`: the 007B reader, byte for byte (the baseline).
- `tesseract`: the 007C reader with Tesseract only.
- `paddle`: PaddleOCR reads every page. Tesseract only cross-checks references that contain O, I or L.
- `hybrid`: Tesseract first. PaddleOCR runs only when Tesseract's reference is missing, uncertain or in conflict, or the amount is missing.

| Engine | A: automatic correct | S: automatic correct | B: amount / status correct | Unsafe (all sets) | CER A / S / B |
|---|---|---|---|---|---|
| tesseract-007b | 16/27 | 11/20 | 19/19 / 19/19 | 0 | 0.286 / 0.239 / 0.082 * |
| tesseract | 17/27 | 12/20 | 19/19 / 19/19 | 0 | 0.062 / 0.025 / 0.059 |
| paddle | 16/27 | 19/20 | 19/19 / 19/19 | 0 | 0.057 / 0.040 / 0.018 |
| **hybrid** | **17/27** | **19/20** | 19/19 / 19/19 | **0** | 0.062 / 0.024 / 0.059 |

\* The 007B reader does not expose its final text. Its CER is measured on the first OCR pass, captured by a hook, so it is not directly comparable.

"Unsafe" means a wrong reference, amount or status accepted without a flag. It was 0 for every engine on every set. CER and WER compare the recognized text with the ground truth after collapsing whitespace.

**Reading the numbers:**
- **PaddleOCR reads characters better on hard images.** S rises from 12 to 19 of 20 (it recovers S04, S06, S12, S13, S14, S16 and S17), and B has the lowest CER. It does not help on clear set-A receipts, and it is about five times slower.
- **Hybrid gets PaddleOCR's result on the hard cases and Tesseract's speed on the easy ones.** PaddleOCR read the whole page on 14 of 66 documents (A 7, S 6, B 1), and its reading replaced Tesseract's on 5 of the set-S ones (S04, S06, S12, S16, S19). Separately, when a Tesseract reference contains O, I or L, hybrid has PaddleOCR re-read only that reference's crop, which is targeted, not a second whole-page read. That is how S13, S14 and S17 were accepted. On the Tesseract engine they stay held, because there is no second opinion.
- **Native PDFs do not depend on the engine.** In set A, 4 of 7 are automatic with every engine and the median is about 0.3–0.4 s; the other 3 are expected fallbacks. Text PDFs in set B take about 0.45 s. Only scanned PDFs need OCR. Details in [by-kind.json](by-kind.json).

### Where the remaining fallbacks come from (WO-183 classes)

| Engine | A: avoidable | S: avoidable | Expected by design (A / B) |
|---|---|---|---|
| tesseract-007b | 2 (OCR) | 9 (5 OCR characters, 4 validation holds) | 9 / 19 |
| tesseract | 1 (OCR, R10) | 8 (5 OCR characters, 3 validation holds) | 9 / 19 |
| paddle | 2 (R10 OCR; R12-rot held by the cross-check) | 1 (S15 held) | 9 / 19 |
| hybrid | 1 (R10 OCR) | 1 (S15: OCR character, flagged) | 9 / 19 |

"Avoidable" means the parser gets the reference from perfect text and the reader did not, so a better reading would fix it. "Expected" means no reading can produce an automatic reference, so manual entry is the correct outcome:
- Set A, 6 receipts: no usable reference (a cropped reference, a 24-megapixel file over the limit, a 3-page document, the reference only on page 4, no reference printed).
- Set A, 3 receipts: genuine conflicts (two different references, or a provider mismatch).
- Set B, 18 documents: a fictional reference format that the production rules refuse; 1 more has no reference.

**Before and after, with identical fixtures (WO-192):** automatic references rose from 27/66 (007B) to 29/66 (007C Tesseract) and 36/66 (007C hybrid). Unsafe results stayed at 0. Avoidable fallbacks fell from 11 to 9 (Tesseract) and to 2 (hybrid).

## Latency and resources (WO-193, WO-199)

Developer laptop (20 logical CPUs, Windows 11). Not the VPS. Latency drifted about 35% between runs on this laptop, so compare engines within a column, not across separate runs.

| Engine | First receipt (includes model load) | Median A / S / B | p95 A / S / B |
|---|---|---|---|
| tesseract | 1.4 s | 0.79 / 0.98 / 2.5 s | 1.3 / 3.7 / 4.3 s |
| paddle | 8.3 s | 4.8 / 5.5 / 6.5 s | 5.9 / 14.3 / 8.3 s |
| hybrid | 1.4 s (PaddleOCR loads on first use) | 0.86 / 1.16 / 2.7 s | 8.2 / 9.5 / 11.3 s |

The hybrid p95 is the receipts where PaddleOCR runs. Memory on the laptop: Tesseract reader peak about 271 MB RSS; PaddleOCR sidecar peak about 370 MB.

The 2 vCPU / 4 GB container figures are the ones to plan with. Hybrid: 19/20, median 1.3 s, p95 9.7 s, 23 receipts per minute on the stress set, peak 726 MiB. See [../container/README.md](../container/README.md).

## Selected configuration (WO-200, proposed decision D-71)

**Hybrid: Tesseract primary, PaddleOCR fallback.** Founder approval is pending.

| Option | Verdict |
|---|---|
| Improved Tesseract only | Fastest and smallest (523 MB image, 266 MiB). Leaves 7 of 20 hard receipts to manual entry that hybrid reads automatically. Keep it as the rollback (`OCR_ENGINE=tesseract`). |
| PaddleOCR primary | Same accuracy as hybrid here, but about five times slower on every receipt and the highest memory use. No benefit over hybrid. |
| **Tesseract primary, PaddleOCR fallback** | Best result on every set, with 0 unsafe results. Costs a 2.69 GB image and about 450 MiB more memory, still well inside VPS-1. |
| PaddleOCR primary, Tesseract fallback | Only one document (R12-rot) is read by Tesseract and missed by PaddleOCR. Hybrid already covers it because Tesseract runs first. Not worth the latency. |

Not done: EasyOCR (deferred by the founder), larger PaddleOCR models (the mobile models already reach 19/20; a larger model is slower and was not needed), and oneDNN acceleration (fails on paddlepaddle 3.3.1, MC-OCR-001).

**This recommendation rests on synthetic and fictional documents.** Re-run the benchmark on set C before treating it as final.

## Engine configuration and versions (WO-194)

- **Tesseract:** tesseract.js 7.0.0, English `4.0.0_best_int` traineddata (@tesseract.js-data), page mode 6 set at worker start (MC-REC-018).
- **PDF:** pdfjs-dist 6.5.438 text layer first; OCR only for pages without text.
- **QR:** jsqr 1.4.0.
- **PaddleOCR:** paddleocr 3.8.0, paddlepaddle 3.3.1 (CPU), paddlex 3.8.0, Python 3.13.7, in an isolated venv (`services/receipt-processor/paddle/requirements.txt`, 72 pinned packages). Models: PP-OCRv5_mobile_det (4.9 MB) and en_PP-OCRv5_mobile_rec (8.0 MB), SHA-256-locked in `paddle/models.lock.json`; the sidecar refuses to start on a mismatch. CPU only, 2 threads, oneDNN off, detection side limit 960 px, text-line orientation off (rotation is handled by the reader). Runs offline as one persistent sidecar process (`paddle/ocr_sidecar.py`, JSON lines over stdin). Licence: Apache-2.0 (PaddleOCR and PaddlePaddle).
- **Why the mobile models:** they are small enough for VPS-1 and load in about 3.5 s. They read 19 of the 20 stress receipts, and the miss (S15) is caught by the reference check, so a larger model has nothing measurable left to win here.

## Reproduce

```powershell
npm run bench:parser                                                         # evaluation B (perfect text)
npm run bench:ocr -- --engines tesseract-007b,tesseract,paddle,hybrid --sets A,S,B --out tests/bench/results/run
node tests/bench/classify.mjs --parser tests/bench/results/parser-ground-truth.json `
  --ocr tests/bench/results/run/ocr-tesseract-007b+tesseract+paddle+hybrid-ASB.json `
  --out failure-classes.json --summary summary.json
```

Set B needs `private-qa/ms-trading-v3` (git-ignored; add `--qa <path>` from a worktree). PaddleOCR needs its venv and models: see `services/receipt-processor/paddle/README.md`. The committed summary combines four runs: 007B baseline, 007C Tesseract, PaddleOCR from run 3, and the final hybrid. The `sources` field in `summary.json` lists them. The labelled `--ocr label=file#engine` form of `classify.mjs` picks one engine from a file.

## Set C: genuine receipts (BLOCKED)

Put authorized genuine receipts in `private-qa/genuine/` (git-ignored, never committed, never sent to an online service), with a hand-checked `ground-truth.json`:

```json
{
  "docs": [
    {
      "id": "G001",
      "file": "cbe-app-001.png",
      "kind": "image",
      "partition": "dev",
      "text": "the full text as printed, typed by hand",
      "expected": { "provider": "cbe", "reference": "FT…", "amountMinor": 300000, "status": "completed" },
      "absent": []
    }
  ]
}
```

- `kind` is `image` or `pdf`.
- `partition` is `dev` or `holdout`. Variants of one original (crop, compression, dark mode) stay in the same partition.
- `absent` lists fields the receipt does not show.

Then run `npm run bench:parser -- --genuine private-qa/genuine` and `npm run bench:ocr -- --engines tesseract,paddle,hybrid --sets C`.
