"""Serverless GPU deployment for Folio on Modal (scales to zero when idle).

Usage (from the project root):
  1. npm run build
  2. pip install modal && modal setup
  3. modal secret create folio-secrets \\
       DEEPSEEK_API_KEY=... \\
       QWEN_API_KEY=... \\
       FOLIO_ACCESS_PASSWORD=optional-shared-passcode
  4. modal run deploy/modal_app.py::download_model
  5. modal deploy deploy/modal_app.py
"""

from __future__ import annotations

import os
from pathlib import Path

import modal

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
CACHE_DIR = "/cache/huggingface"
APP_DIR = "/app"

if modal.is_local() and not (DIST / "index.html").is_file():
    raise RuntimeError(
        "Frontend build missing (dist/index.html). Run `npm run build` before deploying."
    )

app = modal.App(os.getenv("FOLIO_MODAL_APP", "folio"))
weights_volume = modal.Volume.from_name(
    "folio-detectorscope-weights", create_if_missing=True
)
secrets = modal.Secret.from_name("folio-secrets")

GPU = os.getenv("FOLIO_MODAL_GPU", "L4")
SCALEDOWN_SECONDS = int(os.getenv("FOLIO_MODAL_SCALEDOWN", "300"))

base_image = (
    modal.Image.debian_slim(python_version="3.11")
    .pip_install(
        "torch>=2.6,<3",
        "detectorscope==0.0.1",
        "transformers==4.57.6",
        "huggingface-hub>=0.34,<1",
        "safetensors>=0.4.3",
        "sentencepiece>=0.2",
        "protobuf>=5",
        "fastapi>=0.115,<1",
        "uvicorn>=0.34,<1",
        "httpx>=0.28,<1",
    )
    .env(
        {
            "HF_HOME": CACHE_DIR,
            "FOLIO_DEVICE": "cuda",
            "FOLIO_DTYPE": "bfloat16",
            "FOLIO_PUBLIC_SPACE": "0",
            "FOLIO_TRUST_PROXY": "1",
            "PYTHONPATH": APP_DIR,
        }
    )
    .add_local_dir(
        ROOT / "server",
        f"{APP_DIR}/server",
        ignore=["__pycache__", "*.pyc", "test_*.py"],
    )
    .add_local_dir(
        ROOT / "scripts",
        f"{APP_DIR}/scripts",
        ignore=["__pycache__", "*.pyc"],
    )
    .add_local_dir(DIST, f"{APP_DIR}/dist")
)


@app.function(
    image=base_image,
    volumes={CACHE_DIR: weights_volume},
    timeout=1800,
    cpu=4,
    memory=8192,
)
def download_model() -> str:
    """Download and SHA-256 verify the ~11.8 GB DetectorScope weights once (CPU-only)."""
    from scripts.download import install

    install()
    weights_volume.commit()
    return f"DetectorScope weights verified and saved to {CACHE_DIR}"


@app.function(
    image=base_image,
    gpu=GPU,
    memory=24576,
    volumes={CACHE_DIR: weights_volume},
    secrets=[secrets],
    scaledown_window=SCALEDOWN_SECONDS,
    timeout=600,
    max_containers=int(os.getenv("FOLIO_MODAL_MAX_CONTAINERS", "2")),
)
@modal.concurrent(max_inputs=8)
@modal.asgi_app()
def web():
    """Serve Folio's React frontend + FastAPI backend on an on-demand GPU."""
    weights_volume.reload()
    from server import app as folio_app

    if folio_app.detector.status()["ready"]:
        folio_app.detector._load()
    return folio_app.api
