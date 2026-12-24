"""Install the immutable FT-SAE snapshot. Plain HTTP supports resuming interrupted downloads."""

import hashlib
import os
import time
from pathlib import Path

os.environ.setdefault("HF_HUB_DISABLE_XET", "1")
os.environ.setdefault("HF_HUB_DOWNLOAD_TIMEOUT", "120")
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
from huggingface_hub import snapshot_download, model_info
from server.detector import MODEL_ID, REVISION


def install():
    for attempt in range(5):
        try:
            root = Path(
                snapshot_download(
                    MODEL_ID,
                    revision=REVISION,
                    ignore_patterns=["heads/xgb*"],
                    max_workers=3,
                )
            )
            for file in model_info(
                MODEL_ID, revision=REVISION, files_metadata=True
            ).siblings:
                if file.rfilename.startswith("heads/xgb") or not file.lfs:
                    continue
                with (root / file.rfilename).open("rb") as stream:
                    if (
                        hashlib.file_digest(stream, "sha256").hexdigest()
                        != file.lfs.sha256
                    ):
                        raise RuntimeError(f"Corrupted download: {file.rfilename}")
            print("Model verified:", root)
            return
        except (OSError, TimeoutError):
            if attempt == 4:
                raise
            time.sleep(5 * 2**attempt)


if __name__ == "__main__":
    install()
