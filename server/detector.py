"""Offline, single-flight adapter for the published DetectorScope FT-SAE model.

Install the pinned snapshot once. Serving never downloads code/weights and never
sends drafts to the Hub. The optional hosted adapter lives outside this module.
"""

from __future__ import annotations

import json
import math
import os
from pathlib import Path
from threading import Lock
from typing import Any

MODEL_ID = "liamdugan/detector-scope"
REVISION = "9baaff9e2d1cdb79cafa90cdb27811b847e69dae"
MAX_TOKENS = 1024  # detectorscope 0.0.1 HFExtractor truncates here, including BOS.
_LAYERS = (7, 13, 17, 22)
_WIDTH = 16_384


class DetectorUnavailable(RuntimeError):
    """Safe to show to a user. Never include a draft or a machine path."""


def _snapshot() -> Path:
    if path := os.getenv("FOLIO_MODEL_DIR"):
        return Path(path).expanduser()
    default = Path(os.getenv("XDG_CACHE_HOME", "~/.cache")) / "huggingface"
    home = Path(os.getenv("HF_HOME") or default)
    cache = os.getenv("HF_HUB_CACHE") or os.getenv("HUGGINGFACE_HUB_CACHE")
    hub = Path(cache).expanduser() if cache else home.expanduser() / "hub"
    return hub / f"models--{MODEL_ID.replace('/', '--')}" / "snapshots" / REVISION


def _check_snapshot(root: Path, tau: float) -> bool:
    files = (
        "config.json",
        "model.safetensors",
        "features.jsonl",
        f"heads/logreg_tau{tau:.2f}.safetensors",
        "extractor/config.json",
        "extractor/tokenizer.json",
        "extractor/tokenizer_config.json",
        "extractor/model.safetensors.index.json",
    )
    try:
        if not all((root / name).is_file() for name in files):
            return False
        index = json.loads((root / files[-1]).read_text(encoding="utf-8"))
        shards = set(index["weight_map"].values())
        return bool(shards) and all(
            (root / "extractor" / shard).is_file() for shard in shards
        )
    except (OSError, KeyError, ValueError, TypeError, AttributeError):
        return False


def _offsets(tokenizer: Any, text: str) -> list[tuple[int, int]]:
    """Convert exact tokenizer offsets from code points to browser UTF-16 units."""
    encoded = tokenizer(text, truncation=False, return_offsets_mapping=True)
    count = len(encoded["input_ids"])
    if count > MAX_TOKENS:
        raise ValueError(
            f"This draft uses {count:,} tokens. DetectorScope can scan up to "
            f"{MAX_TOKENS:,} at once. Choose a shorter section to avoid truncation."
        )
    if count == 0:
        raise ValueError("Add some text before scanning.")
    # Reproduce the extractor's batched, padded tokenization. A different ID
    # sequence would make an apparently valid offset map unsafe for editing.
    actual = tokenizer([text], padding=True, truncation=True, max_length=MAX_TOKENS)
    offsets = encoded["offset_mapping"]
    if actual["input_ids"][0] != encoded["input_ids"] or len(offsets) != count:
        raise DetectorUnavailable(
            "The detector could not align this draft with its tokens."
        )
    positions = [0]
    for char in text:
        positions.append(positions[-1] + (2 if ord(char) > 0xFFFF else 1))
    result = []
    for start, end in offsets:
        if not 0 <= start <= end <= len(text):
            raise DetectorUnavailable("The detector returned an invalid text position.")
        result.append((positions[start], positions[end]))
    return result


def _ranges(
    offsets: list[tuple[int, int]], highlights: list[tuple[int, float]]
) -> list[dict]:
    """Group consecutive active token pieces, preserving the peak activation."""
    result: list[dict] = []
    for index, activation in highlights:
        if not 0 <= index < len(offsets) or not math.isfinite(activation):
            raise DetectorUnavailable("DetectorScope returned invalid highlight data.")
        start, end = offsets[index]
        if start == end:  # Synthetic tokens do not map to editable characters.
            continue
        if result and start <= result[-1]["end"]:
            previous = result[-1]
            previous["start"] = min(previous["start"], start)
            previous["end"] = max(previous["end"], end)
            previous["activation"] = max(previous["activation"], activation)
        else:
            result.append({"start": start, "end": end, "activation": activation})
    return result


def _result(out: Any, table: dict, offsets: list, tau: float, threshold: float) -> dict:
    """Keep all signed contributions, including those with no editable span."""
    if not all(math.isfinite(v) for v in (out.logit, out.bias, threshold, out.p_ai)):
        raise DetectorUnavailable(
            "The model produced a non-finite score. Check its precision."
        )
    total = out.bias + math.fsum(f.importance for f in out.features)
    if not math.isclose(total, out.logit, abs_tol=1e-4, rel_tol=1e-5):
        raise DetectorUnavailable(
            "The model evidence did not reconcile with its score."
        )
    features = []
    for item in out.features:
        row = table.get(item.id, {})
        layer_rank, index = divmod(item.id, _WIDTH)
        feature = {
            "id": f"{_LAYERS[layer_rank]}_{index}",
            "description": item.description
            or "No validated description for this feature",
            "importance": item.importance,
            "ranges": _ranges(offsets, item.highlights or []),
        }
        correlation = row.get("correlation")
        if (
            correlation
            and isinstance(correlation[0], (float, int))
            and math.isfinite(correlation[0])
        ):
            feature["fidelity"] = correlation[0]
        features.append(feature)
    return {
        "model": MODEL_ID,
        "score": out.p_ai,
        "logit": out.logit,
        "bias": out.bias,
        "tokenCount": len(offsets),
        "features": features,
        "tau": tau,
        "threshold": threshold,
    }


def _last_logit(_module, args, kwargs):
    # Only residual-stream hooks are used. Suppress unused full-vocabulary
    # predictions for prior positions (~1 GB at maximum context in float32).
    return args, {**kwargs, "logits_to_keep": 1, "use_cache": False}


def _explain(model: Any, text: str, count: int):
    """Use the released encoders, max pool and logistic head unmodified.

    DetectorScope.forward(..., return_highlights=True) builds a full sparse COO
    tensor on the extractor's device. MPS lacks sparse COO support. Gather just
    the active *head* columns on-device and materialize their locations on CPU.
    """
    import torch
    from detectorscope.model.detectors.auditable import Extraction

    with torch.inference_mode():
        try:
            activations = model.get_sae_activations([text])
        finally:
            # Upstream retains the last document's hidden states on the instance.
            model.extractor.captured_activation.clear()
        if any(a.shape != (1, count, _WIDTH) for a in activations):
            raise DetectorUnavailable("The extractor returned an incomplete document.")
        out = model.explain(Extraction(model.pool(activations).cpu()))
        hits: dict[int, list[tuple[int, float]]] = {}
        for layer, matrix in enumerate(activations):
            ids = [f.id for f in out.features if f.id // _WIDTH == layer]
            if not ids:
                continue
            indices = torch.tensor([i % _WIDTH for i in ids], device=matrix.device)
            selected = matrix[0].index_select(1, indices).cpu()
            rows, cols = selected.nonzero(as_tuple=True)
            values = selected[rows, cols].tolist()
            for token, col, value in zip(rows.tolist(), cols.tolist(), values):
                hits.setdefault(ids[col], []).append((token, value))
        out.features = [f._replace(highlights=hits.get(f.id)) for f in out.features]
        return out


class Detector:
    """Share one per process. Hooked forward passes must never overlap."""

    def __init__(self):
        self.root = _snapshot()
        self.tau = float(os.getenv("FOLIO_TAU", "0.85"))
        if self.tau not in {i / 20 for i in range(20)}:
            raise ValueError(
                "FOLIO_TAU must be a published head from 0.00 to 0.95 in steps of 0.05."
            )
        self.device = os.getenv("FOLIO_DEVICE", "auto").lower()
        self.dtype = os.getenv("FOLIO_DTYPE", "auto").lower()
        self._model = None
        self._lock = Lock()

    def status(self) -> dict:
        return {
            "ready": self._model is not None or _check_snapshot(self.root, self.tau),
            "loaded": self._model is not None,
            "device": self.device,
            "dtype": self.dtype,
            "model": MODEL_ID,
            "tau": self.tau,
            "maxTokens": MAX_TOKENS,
        }

    def _load(self):
        if self._model is not None:
            return self._model
        if not _check_snapshot(self.root, self.tau):
            raise DetectorUnavailable(
                "The local DetectorScope download is missing or incomplete. "
                "Finish downloading the model and retry."
            )
        try:
            import torch
            from detectorscope import AuditableDetector
        except ImportError as exc:
            raise DetectorUnavailable(
                "Install the local DetectorScope dependencies first."
            ) from exc

        device = self.device
        if device == "auto":
            device = (
                "cuda"
                if torch.cuda.is_available()
                else "mps"
                if torch.backends.mps.is_available()
                else "cpu"
            )
        if device not in ("cuda", "mps", "cpu"):
            raise DetectorUnavailable("FOLIO_DEVICE must be auto, cuda, mps or cpu.")
        dtype = self.dtype
        if dtype == "auto":
            dtype = "bfloat16" if device == "mps" else "float32"
        if dtype not in ("float32", "float16", "bfloat16"):
            raise DetectorUnavailable(
                "FOLIO_DTYPE must be auto, float32, float16 or bfloat16."
            )
        try:
            model = AuditableDetector.from_pretrained(
                str(self.root),
                local_files_only=True,
                head="logreg",
                tau=self.tau,
                torch_dtype=dtype,
            )
            if (
                model.hooks != [f"model.layers.{i + 1}" for i in _LAYERS]
                or not model.extractor
            ):
                raise DetectorUnavailable(
                    "Expected the general-domain FT-SAE model bundle."
                )
            # HFExtractor is not an nn.Module, so model.to() only moves the SAEs.
            model.extractor.device = device
            language_model = model.extractor.model.to(device).eval()
            language_model.register_forward_pre_hook(_last_logit, with_kwargs=True)
            model.to(device).eval()
            self.device, self.dtype, self._model = device, dtype, model
            return model
        except DetectorUnavailable:
            raise
        except Exception as exc:
            raise DetectorUnavailable(
                "DetectorScope could not load. Verify the model files, available memory and device."
            ) from exc

    def analyze(self, text: str) -> dict:
        if not text.strip():
            raise ValueError("Add some text before scanning.")
        with self._lock:
            model = self._load()
            offsets = _offsets(model.extractor.tokenizer, text)
            try:
                out = _explain(model, text, len(offsets))
                return _result(
                    out, model.feature_table, offsets, self.tau, model.head.threshold
                )
            except DetectorUnavailable:
                raise
            except Exception as exc:
                raise DetectorUnavailable(
                    "The local scan failed. Retry with a shorter passage or use the CPU device."
                ) from exc
