# PaddleOCR engine for the receipt reader (MC-INTEGRATION-007C)

PaddleOCR is an optional second OCR engine. Tesseract stays the default and the rollback. Everything runs locally on the CPU: no receipt, image or text ever leaves the machine, and nothing is downloaded while the service runs.

## How it fits

`paddle.mjs` starts `ocr_sidecar.py` once, in its own Python virtual environment, and keeps it running. The reader sends it page images over stdin. The sidecar returns text lines with boxes and scores. If the sidecar crashes or takes too long, it is restarted, and that receipt falls back to the normal safe path (the customer is asked for the reference).

Choose the engine with `OCR_ENGINE`, or `--ocr-engine` on `server.mjs`. You never change code to switch:

| Value | What runs | Use |
|---|---|---|
| `tesseract` (default) | Tesseract.js only | Rollback; no Python needed |
| `paddle` | PaddleOCR reads every page; Tesseract is used only to cross-check references that contain O, I or L | Same automatic references as hybrid on the stress set (19/20), but the slowest: median about 5 s per image on the dev laptop, 3.5 s in the 2 vCPU container |
| `hybrid` | Tesseract first; PaddleOCR only when Tesseract leaves the reference uncertain, missing or in conflict, or the amount missing | Recommended (007C report §E): 19/20 on the stress set versus 12/20 for Tesseract, with no unsafe results; PaddleOCR ran on 14 of 66 synthetic receipts |

## Versions and models (pinned)

| Item | Version | Where pinned |
|---|---|---|
| Python | 3.13.7 (dev laptop and container base `python:3.13.7-slim-bookworm`) | Dockerfile |
| paddlepaddle (CPU) | 3.3.1 | `requirements.txt` |
| paddleocr / paddlex | 3.8.0 / 3.8.0 | `requirements.txt` (full dependency freeze) |
| Detection model | `PP-OCRv5_mobile_det` (4.9 MB) | `models.lock.json` (SHA-256 per file) |
| Recognition model | `en_PP-OCRv5_mobile_rec` (8.0 MB) | `models.lock.json` |

Why these models:
- The fields we need (reference, amount, status, dates) are printed in Latin script on CBE and telebirr receipts. The English recognition model covers them and is the smallest.
- The mobile models are built for CPU. The server variants are much larger and were not evaluated in this batch.
- Document orientation, unwarping and text-line orientation are switched off. The reader already retries rotated pages itself, and each extra model costs time on every page.
- The detection input is capped at 960 px on the longest side (`PADDLE_DET_LIMIT`). On the dev laptop with 2 threads, 960 px took 6.6 to 6.8 s per test image and 1280 px took 7.1 to 7.9 s. Accuracy at 1280 px was not benchmarked.

Licence: PaddlePaddle and PaddleOCR are published under the Apache License 2.0, and the PP-OCRv5 models are published by the PaddleOCR project. Confirm this in the pre-launch legal review.

## Install (Windows, once)

Run from `services/receipt-processor`. This touches only this folder. It does not change your global Python.

```powershell
py -3.13 -m venv paddle\.venv
paddle\.venv\Scripts\python.exe -m pip install -r paddle\requirements.txt
paddle\.venv\Scripts\python.exe -I paddle\fetch_models.py --check
```

`--check` downloads the two public model packages and fails unless every file matches `models.lock.json`. The download is about 13 MB. Run `fetch_models.py` without `--check` only when you deliberately change models. It rewrites the lock, and that change must be reviewed.

The sidecar checks every model file against the lock each time it starts, and refuses to run on any difference.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `OCR_ENGINE` | `tesseract` | `tesseract`, `paddle` or `hybrid` |
| `PADDLE_THREADS` | 2 | CPU threads for PaddleOCR (the target VPS has 2 vCPU) |
| `PADDLE_DET_LIMIT` | 960 | Longest side, in px, for text detection |
| `PADDLE_MKLDNN` | 0 | oneDNN acceleration. paddlepaddle 3.3.1 fails with it on Windows and in the Linux container (MC-OCR-001). Leave it off. |
| `PADDLE_START_MS` | 120000 | Longest wait for the models to load |
| `PADDLE_PYTHON` | `paddle/.venv` interpreter | Another interpreter, if needed |
| `PADDLE_MODELS` | `paddle/models` | Model folder, checked against the lock |

## Container

`docker build --target paddle -f services/receipt-processor/Dockerfile -t ms-trading/receipt-processor:<version>-paddle .` (from the repository root) builds the same service with this engine included. The build fails if the downloaded models differ from the lock. The default build (no `--target`) stays Tesseract-only.
