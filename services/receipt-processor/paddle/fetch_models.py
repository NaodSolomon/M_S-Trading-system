"""One-time model download for the PaddleOCR sidecar (MC-INTEGRATION-007C, WO-195/201).

Downloads the pinned PaddleOCR models through paddlex (public model files only; no receipt ever leaves the machine),
copies them to ./models/<name>/ and writes models.lock.json with the SHA-256 of every file. The sidecar then runs
offline and refuses to start when a file differs from the lock.

    paddle/.venv/Scripts/python.exe -I paddle/fetch_models.py [--models PP-OCRv5_mobile_det,en_PP-OCRv5_mobile_rec]
"""
import argparse
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT = "PP-OCRv5_mobile_det,en_PP-OCRv5_mobile_rec"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", default=DEFAULT)
    ap.add_argument("--out", default=str(HERE / "models"))
    args = ap.parse_args()
    os.environ.setdefault("PADDLE_PDX_CACHE_HOME", str(HERE / ".cache"))
    from paddlex.inference.utils.official_models import official_models  # noqa: E402 (after the cache env)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    lock_file = HERE / "models.lock.json"
    lock = json.loads(lock_file.read_text()) if lock_file.exists() else {"note": "SHA-256 of every model file; the sidecar refuses to start on a mismatch.", "models": {}}
    for name in [m.strip() for m in args.models.split(",") if m.strip()]:
        src = Path(official_models[name])
        dst = out / name
        if dst.exists():
            shutil.rmtree(dst)
        shutil.copytree(src, dst)
        files = {str(p.relative_to(dst)).replace(os.sep, "/"): sha256(p) for p in sorted(dst.rglob("*")) if p.is_file()}
        lock["models"][name] = {"files": files, "bytes": sum(p.stat().st_size for p in dst.rglob("*") if p.is_file())}
        print(f"{name}: {len(files)} files, {lock['models'][name]['bytes'] / 1e6:.1f} MB", flush=True)
    import paddle  # noqa: E402
    import paddleocr  # noqa: E402

    lock["versions"] = {"python": sys.version.split()[0], "paddlepaddle": paddle.__version__, "paddleocr": paddleocr.__version__}
    lock_file.write_text(json.dumps(lock, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
