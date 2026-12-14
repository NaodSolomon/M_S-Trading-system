"""PaddleOCR sidecar for the receipt reader (MC-INTEGRATION-007C, WO-195). Started and owned by paddle.mjs.

Protocol: one JSON object per line. Request {"id", "png": base64}; reply {"id", "lines": [{"text", "score", "box"}],
"w", "h", "ms"} or {"id", "error"}. First line out is {"ready": true, ...} once the models are loaded.
Local inference on CPU only, from the model directories in PADDLE_MODELS (verified against models.lock.json). No temp
files: images arrive as bytes and are decoded in memory. Library log output goes to stderr; stdout carries only the
protocol.
"""
import base64
import hashlib
import json
import os
import sys
import time
from pathlib import Path

# The protocol keeps the real stdout; everything else printed to "stdout" (library logs) goes to stderr.
_proto = os.fdopen(os.dup(1), "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
sys.stdout = sys.stderr

HERE = Path(__file__).resolve().parent
os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(HERE / ".cache"))
os.environ["PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK"] = "True"  # never contact model hosts at start-up


def send(obj) -> None:
    _proto.write(json.dumps(obj, ensure_ascii=False) + "\n")
    _proto.flush()


def verify(models: Path, names) -> None:
    lock = json.loads((HERE / "models.lock.json").read_text())
    for name in names:
        expected = lock["models"].get(name)
        if not expected:
            raise RuntimeError(f"model {name} is not in models.lock.json")
        for rel, digest in expected["files"].items():
            p = models / name / rel
            h = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else None
            if h != digest:
                raise RuntimeError(f"model file {name}/{rel} does not match models.lock.json")


def main() -> None:
    models = Path(os.environ.get("PADDLE_MODELS", HERE / "models"))
    det = os.environ.get("PADDLE_DET_MODEL", "PP-OCRv5_mobile_det")
    rec = os.environ.get("PADDLE_REC_MODEL", "en_PP-OCRv5_mobile_rec")
    threads = int(os.environ.get("PADDLE_THREADS", "2"))
    t0 = time.time()
    try:
        verify(models, [det, rec])
        import cv2  # noqa: E402
        import numpy as np  # noqa: E402
        from paddleocr import PaddleOCR  # noqa: E402

        ocr = PaddleOCR(
            use_doc_orientation_classify=False,
            use_doc_unwarping=False,
            use_textline_orientation=False,
            text_detection_model_name=det,
            text_detection_model_dir=str(models / det),
            text_recognition_model_name=rec,
            text_recognition_model_dir=str(models / rec),
            device="cpu",
            cpu_threads=threads,
            # oneDNN fails on paddlepaddle 3.3.1 on Windows AND in the Linux container (NotImplementedError in
            # onednn_instruction.cc, MC-OCR-001, 007C): off everywhere unless explicitly re-enabled for a test.
            enable_mkldnn=os.environ.get("PADDLE_MKLDNN", "0") == "1",
            # Detection resolution: the longest side is scaled to this many px (measured trade-off in the benchmark).
            text_det_limit_type=os.environ.get("PADDLE_DET_LIMIT_TYPE", "max"),
            text_det_limit_side_len=int(os.environ.get("PADDLE_DET_LIMIT", "960")),
        )
    except Exception as e:  # reported to paddle.mjs, which fails the job (the reader keeps Tesseract)
        send({"fatal": f"{type(e).__name__}: {str(e)[:200]}"})
        return
    import paddle  # noqa: E402

    send({"ready": True, "loadMs": int((time.time() - t0) * 1000), "det": det, "rec": rec, "threads": threads, "pid": os.getpid(), "paddle": paddle.__version__})
    for raw in sys.stdin:
        try:
            req = json.loads(raw)
        except ValueError:
            continue
        rid = req.get("id")
        try:
            t1 = time.time()
            buf = np.frombuffer(base64.b64decode(req["png"]), dtype=np.uint8)
            img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
            if img is None:
                raise ValueError("undecodable image")
            res = ocr.predict(img)[0]
            boxes = res["rec_boxes"]
            lines = [
                {"text": str(t), "score": round(float(s), 4), "box": [int(v) for v in boxes[i]]}
                for i, (t, s) in enumerate(zip(res["rec_texts"], res["rec_scores"]))
            ]
            send({"id": rid, "lines": lines, "w": int(img.shape[1]), "h": int(img.shape[0]), "ms": int((time.time() - t1) * 1000)})
        except Exception as e:
            send({"id": rid, "error": f"{type(e).__name__}: {str(e)[:200]}"})


if __name__ == "__main__":
    main()
