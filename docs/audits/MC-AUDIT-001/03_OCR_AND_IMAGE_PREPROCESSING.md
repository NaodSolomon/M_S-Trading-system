# 3. OCR and image preprocessing

Source: `services/receipt-processor/reader.mjs` (300 lines). Measurements: this laptop, fictional fixtures. Scripts are in [diagnostics/](diagnostics/); sanitized results in `docs/evidence/mc-audit-001/`.

## What the reader does to an image

| Step | Code | Setting | Measured (12 new screenshots, 916 x 1717) |
|---|---|---|---|
| Type and size check from the header | `read()`, `sniff.mjs` | PNG, JPEG, WebP, PDF; 10 MB; 10,000 px side; 25 MP | under 1 ms |
| Decode | `loadImage` (@napi-rs/canvas) | No EXIF orientation handling of our own | 22 ms median, with scaling |
| Scale | `readImage` lines 182-185 | Down to 2400 px longest side; up to 1200 px (at most 3x) for small images; otherwise unchanged | no scaling applied to these files |
| Flatten onto white | `whiteCanvas` | For transparent PNGs | included above |
| QR scan | `qrOf` (jsQR, both polarities) | Whole working image | 223 ms median |
| OCR pass 1, page mode | `ocr`, PSM 3 | English LSTM model, no whitelist | 1,660 ms median |
| OCR pass 2, row mode | PSM 4 | Only if reference or amount is missing | about the same again |
| OCR passes 3 to 5, rotated 90, 270, 180 | PSM 3 | Only while reference or amount is missing | about the same again, each |
| Reference re-check | `checkReference` | Three single-word reads at 24, 48, 72 px height, A-Z and 0-9 only | not reached on this set (no reference extracted) |

**Not implemented:** grayscale conversion, thresholding or binarisation, contrast or sharpening, noise reduction, deskew, cropping, region or column detection, text-height normalisation, EXIF handling, colour handling. Tesseract applies its own internal binarisation. This is a deliberate minimal pipeline, and the experiments below do not show that adding general preprocessing would help.

## Engine facts

- tesseract.js 7.0.0 (WebAssembly build of Tesseract), model `eng` `4.0.0_best_int`, LSTM only. One worker per reader process, reused; loaded from the local package, no network, no disk cache.
- Worker load: 0.3 to 0.5 s. Cold start of a reader child including the first PDF: 1.1 s.
- Output requested: text and blocks (word boxes and confidences are returned). Word boxes are used only by `checkReference`. Confidence is never used (AUD-15).
- Isolation: child process, 384 MB JavaScript heap cap, hard kill at 65 s, recycled above 450 MB.
- Languages: English only. Amharic script on a receipt is not read (AUD-23, not tested: no Amharic-script fixture exists).

## Experiment results

### New screenshots (12)

| Variant | Median time per pass | Amount exact | Status exact | Amount correct in OCR text | Reference correct in OCR text (11 printed) |
|---|---|---|---|---|---|
| Page mode (PSM 3), production size | 1,916 ms | 6 | 8 | 12 | 9 |
| Row mode (PSM 4) | 1,887 ms | 6 | 8 | 12 | 9 |
| Block mode (PSM 6) | 1,934 ms | 6 | 8 | 12 | 9 |
| Sparse mode (PSM 11) | 2,000 ms | 5 | 8 | 12 | 11 |
| Page mode, rows rebuilt from word boxes | 1,916 ms | 6 | 8 | 12 | 9 |
| Page mode at 0.75x | 1,423 ms | 6 | 8 | 12 | 11 |
| Page mode at 0.5x | 1,012 ms | 6 | 8 | 12 | 11 |
| Grayscale and global threshold | 1,118 ms | 6 | 8 | 12 | 11 |
| 2x upscale | 3,304 ms | 6 | 8 | 12 | 9 |
| **Production reader, original file** | **9,451 ms total** | 6 | 8 | | |
| Production reader, simulated Telegram photo 1280 px | 5,507 ms total | 6 | 8 | | |
| Production reader, simulated Telegram photo 800 px | 5,467 ms total | 6 | 8 | | |

No wrong amount or status in any variant.

What this shows:

1. **OCR reads the money correctly every time.** The amount and status are in the raw text in 12 of 12 under every setting. Only 6 and 8 are extracted. The loss is in parsing (document 4).
2. **Segmentation mode does not matter on this set.** The row pass added in 006C extracts exactly what the page pass extracts, at the cost of a second full pass.
3. **Smaller is faster and no worse here.** Half size halves the time and fixes both reference misreads. This is a small sample with large fonts; treat it as a lead, not a setting (AUD-16).
4. **Telegram compression did not hurt.** Same fields from a 1280 px or 800 px JPEG as from the original file (AUD-26).

### Older screenshots (19 stored images)

| Variant | Median time | Reference and amount both found |
|---|---|---|
| Page mode (PSM 3) | 644 ms | 7 |
| Row mode (PSM 4) | 637 ms | 15 |
| Block mode (PSM 6) | 665 ms | 15 |
| Sparse mode (PSM 11) | 632 ms | 15 |
| Page mode, rows rebuilt from word boxes | 644 ms | **15** |
| Grayscale and global threshold | 626 ms | 5 |
| Production reader, original | 1,807 ms total | 15 |
| Production reader, simulated Telegram photo 1280 px / 800 px | 1,685 / 1,489 ms total | 15 / 15 |

What this shows:

5. **The two-column problem is real and has a free fix.** Page mode reads these screens as all labels, then all values. Rebuilding rows from the word boxes that the page pass already returns recovers the same 15 of 19 as the second OCR pass, with no extra recognition time. Row, block and sparse modes also reach 15 in one pass, but they return nothing on a rotated image, which page mode handles.
6. **Binarisation is harmful** on this suite (15 down to 5): it removes coloured status chips and light text. It should not be added.

## The row-by-row fallback (question from the work order)

| Question | Answer | Evidence |
|---|---|---|
| Handles all relevant layouts? | Upright two-column screens: yes. Rotated ones: no, it returns nothing | R12-rot: page 3 fields, rows 0 fields |
| Runs unnecessarily? | Yes, whenever the reference format is not accepted, even if the layout was read correctly | 12 of 12 new screenshots |
| Multiple OCR operations? | Yes: a complete second recognition, plus a second PNG encode of the same canvas | `ocr()` line 136 |
| Duplicates content? | Yes: the full page again; only the richer result is kept | `better()` line 109 |
| Conflicting candidates? | No merging happens, so none; but a tie keeps the first pass, and "more fields" is the only criterion | lines 109, 195 |
| Disproportionate time? | Together with the rotations, 74% of total time for 0 of 12 improvements | metrics.json |
| Discards valid first-pass results? | Not when the first has at least as many fields. If the second has more fields but a different, worse value for one of them, the second wins whole | by construction; not observed |

## Rotation

Tesseract's page mode already reads a 90-degree image upright: R12-rot scored 94 confidence on the first pass. The reader's own rotation loop therefore adds little, and on upright images it is pure cost. Upright first passes scored 80 or more; pages rotated the wrong way 47 or less. A confidence check after pass 1 would skip the loop safely on every image in both suites (AUD-05, AUD-14).

## Spatial information

Word boxes are available now, in the first pass, at no cost. Using them to rebuild rows (finding 5) is the single most useful change. A fuller label-to-value association by position (value is the nearest word to the right of, or below, a label) is a natural next step for layouts where the label and value are far apart, and needs genuine samples to tune.

## Image re-encoding

Each pass converts the working canvas to PNG before recognition: 451 to 724 ms on photo-like screenshots, about 50 ms on flat synthetic ones. JPEG was ten times faster to encode but changed the recognised text on two of four images, so the safe change is to encode once per canvas (AUD-06).

## Where missing fields come from

| Cause | New set | Older suite |
|---|---|---|
| Poor image quality | None (clean fixtures) | R11 (480 px, JPEG quality 45) still read exactly |
| Preprocessing | None found | None found |
| OCR character error | 2 references at production size | 1 reference (R10, letter O for zero, flagged) |
| OCR reading order | None | 8 two-column screens need the row fix; 1 rotated screen still fails |
| Parser | 6 amounts, 4 statuses, every sentence-form reference | 1 payer digits case (R01-dense) |
| Unsupported by design | Provider and reference format, all 19 | Not applicable |

**OCR-level limitations that are real:** single-character confusions in references (O and 0, and an inserted O after C); reading order on two-column screens; nothing but English; no handwriting or stamps (not tested); accuracy on photographed paper or on a photographed phone screen (not tested: no such fixture).
