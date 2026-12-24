"""Compare a temporary edit against the exact scan displayed in the editor."""

from __future__ import annotations

from difflib import SequenceMatcher
import hashlib
import hmac
import json
import math
import secrets

# Process-local receipts keep the API stateless and avoid resending the
# original manuscript to the detector for every preview.
_SIGNING_KEY = secrets.token_bytes(32)


def _sign(text: str, mode: str, payload: str) -> str:
    material = json.dumps([mode, text, payload], ensure_ascii=False).encode()
    return hmac.new(_SIGNING_KEY, material, hashlib.sha256).hexdigest()


def _summary(section: dict) -> list:
    score = float(section["score"])
    if not 0 <= score <= 1:
        raise ValueError("Invalid score")
    return [
        section["start"],
        section["end"],
        section["model"],
        float(section["tau"]),
        score,
    ]


def receipt(text: str, mode: str, sections: list[dict]) -> str:
    payload = json.dumps(
        [_summary(section) for section in sections], separators=(",", ":")
    )
    return _sign(text, mode, payload) + "." + payload


def baseline(text: str, mode: str, token: str) -> list:
    signature, _, payload = token.partition(".")
    if not hmac.compare_digest(signature.encode(), _sign(text, mode, payload).encode()):
        raise ValueError("Recheck this draft to refresh suggestions.")
    return json.loads(payload)


def split_passage(text: str, start: int, end: int) -> tuple[str, str, str]:
    # Browser positions count UTF-16 units. Never split an emoji or locate a
    # repeated passage with a first-occurrence search.
    raw = text.encode("utf-16-le")
    if not 0 <= start < end <= len(raw) // 2 <= 30000:
        raise ValueError("Invalid selection")
    a, b = start * 2, end * 2
    return tuple(chunk.decode("utf-16-le") for chunk in (raw[:a], raw[a:b], raw[b:]))


def improves(
    original: list, candidate: list[dict], index: int, shift: int, *, allow_tie: bool = False
) -> dict | None:
    """Require identical section contents outside the edit and no increase."""
    if len(candidate) != len(original):
        return None
    for i, (prior, section) in enumerate(zip(original, candidate)):
        start, end, model, tau, old = prior
        expected = [
            start + (shift if i > index else 0),
            end + (shift if i >= index else 0),
            model,
            tau,
        ]
        new = _summary(section)
        if new[:-1] != expected or new[-1] > old:
            return None
    before = original[index][-1]
    after = float(candidate[index]["score"])
    # Match Math.round in the score gauge, including exact half points.
    if not allow_tie and math.floor(after * 100 + 0.5) >= math.floor(before * 100 + 0.5):
        return None
    return {"before": before, "after": after, "section": index}


def rank(passage: str, edits: list[dict]) -> list[dict]:
    """Rank comparable results at detector precision, with a minimal-edit tie break."""

    def key(edit: dict):
        similarity = SequenceMatcher(
            None, passage, edit["replacement"], autojunk=False
        ).ratio()
        return edit["comparison"]["after"], -similarity

    return sorted(edits, key=key)
