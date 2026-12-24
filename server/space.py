"""Optional adapter for the authors' public DetectorScope Gradio demo.

Use only after consent. The demo can cache inputs and has shared ZeroGPU
quotas. Its wire format is a UI implementation detail, not a stable API.
Fail closed if that format changes. No returned HTML reaches the browser.
"""

from __future__ import annotations

import html
import json
import math
import time
import uuid
from html.parser import HTMLParser

import httpx

from .generation import hf_token
from .detector import DetectorUnavailable, MODEL_ID, _LAYERS, _WIDTH, _ranges

_API = "https://liamdugan-detector-scope-demo.hf.space/gradio_api/"
_SETTINGS = ["main", "logreg", 0.85]
_UNAVAILABLE = "We couldn’t refresh the scores yet. Please try again in a moment."


def _call(
    client: httpx.Client, session: str, fn: int, data: list, deadline: float
) -> list:
    """One Gradio 5.50 queue job, using the same session for select and run."""
    response = client.post(
        "queue/join",
        json={
            "data": data,
            "session_hash": session,
            "fn_index": fn,
            "event_data": None,
            "trigger_id": None,
        },
    )
    response.raise_for_status()
    event = response.json()["event_id"]
    if not isinstance(event, str) or not event:
        raise DetectorUnavailable(_UNAVAILABLE)
    with client.stream("GET", "queue/data", params={"session_hash": session}) as stream:
        stream.raise_for_status()
        for line in stream.iter_lines():
            if time.monotonic() > deadline or stream.num_bytes_downloaded > 8_000_000:
                raise DetectorUnavailable(_UNAVAILABLE)
            if not line.startswith("data:"):
                continue
            message = json.loads(line[5:])
            if message.get("msg") in {
                "queue_full",
                "server_stopped",
                "close_stream",
                "unexpected_error",
            }:
                raise DetectorUnavailable(_UNAVAILABLE)
            if (
                message.get("event_id") != event
                or message.get("msg") != "process_completed"
            ):
                continue
            if message.get("success") is not True:
                raise DetectorUnavailable(_UNAVAILABLE)
            return message["output"]["data"]
    raise DetectorUnavailable(_UNAVAILABLE)


class _Panel(HTMLParser):
    """Only collect the whole-percent AI gauge and JSON tooltip metadata."""

    def __init__(self):
        super().__init__()
        self.field = None
        self.values = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "text" and attrs.get("class") == "score":
            self.field = "score"
        elif (
            tag == "script"
            and attrs.get("id") == "dscope-info"
            and attrs.get("type") == "application/json"
        ):
            self.field = "features"
        else:
            return
        if self.field in self.values:
            raise ValueError("Duplicate field")
        self.values[self.field] = ""

    def handle_data(self, data):
        if self.field:
            self.values[self.field] += data

    def handle_endtag(self, tag):
        if tag in {"text", "script"}:
            self.field = None


class _Highlights(HTMLParser):
    """Restore original text and offsets, collecting all activations per token."""

    def __init__(self):
        super().__init__()
        self.parts = []
        self.position = 0
        self.active = None
        self.offsets = []
        self.hits = {}
        self.root = False
        self.closed = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = attrs.get("class", "").split()
        if tag == "div" and "highlight-text" in classes and not self.root:
            self.root = True
        elif tag == "br":
            self.handle_data("\n")
        elif tag == "span" and "tok" in classes and self.active is None:
            self.active = attrs["data-a"].split(",")
        else:
            raise ValueError("Unrecognized markup")

    def handle_endtag(self, tag):
        if tag == "span" and self.active is not None:
            self.active = None
        elif tag == "div" and self.root and self.active is None:
            self.closed = True
        else:
            raise ValueError("Invalid token boundaries")

    def handle_data(self, data):
        if not self.root or self.closed:
            raise ValueError("Unexpected text outside token view")
        begin = self.position
        self.parts.append(data)
        self.position += len(data.encode("utf-16-le")) // 2
        if self.active:
            index = len(self.offsets)
            self.offsets.append((begin, self.position))
            for pair in self.active:
                fid, value = pair.split(":")
                activation = float(value)
                if not math.isfinite(activation) or activation < 0:
                    raise ValueError("Invalid activation")
                self.hits.setdefault(fid, []).append((index, activation))


class SpaceTruncated(DetectorUnavailable):
    """The returned text was an exact prefix. It is safe to retry in sections."""


def _parse(text: str, data: list) -> dict:
    if data[0] != "Run":
        raise DetectorUnavailable(_UNAVAILABLE)
    view, panel = _Highlights(), _Panel()
    view.feed(data[2]["value"])
    view.close()
    panel.feed(data[3])
    panel.close()
    restored = "".join(view.parts)
    if (
        view.closed
        and restored
        and text.startswith(restored)
        and len(restored) < len(text)
    ):
        raise SpaceTruncated(
            "This draft exceeds the public model window. Check shorter sections."
        )
    if not view.closed or restored != text:
        raise DetectorUnavailable(
            "The public Space truncated the draft or changed the text. "
            "Scan a shorter section or use local analysis."
        )
    percent = int(panel.values["score"])
    rows = json.loads(panel.values["features"])
    if not 0 <= percent <= 100 or not view.hits.keys() <= rows.keys():
        raise ValueError("Inconsistent evidence")
    features = []
    for fid, row in rows.items():
        layer, number = divmod(int(fid), _WIDTH)
        value = float(row["cf"])
        if not 0 <= layer < len(_LAYERS) or not math.isfinite(value):
            raise ValueError("Invalid feature")
        if row["side"] != ("ai" if value > 0 else "hu"):
            raise ValueError("Inconsistent direction")
        feature = {
            "id": f"{_LAYERS[layer]}_{number}",
            "description": html.unescape(row["title"].removeprefix(f"{fid}: ")),
            "importance": value,
            "ranges": _ranges(view.offsets, view.hits.get(fid, [])),
        }
        if row.get("ai") not in (None, "", "–"):
            fidelity = float(row["ai"])
            if not -1 <= fidelity <= 1:
                raise ValueError("Invalid fidelity")
            feature["fidelity"] = fidelity
        features.append(feature)
    # Gauge and metadata are rounded upstream. Never manufacture precision or
    # infer a token count from the rendered spans (inactive tokens coalesce).
    return {
        "model": MODEL_ID,
        "score": percent / 100,
        "tau": _SETTINGS[2],
        "logit": None,
        "bias": None,
        "tokenCount": None,
        "threshold": None,
        "features": sorted(features, key=lambda f: -abs(f["importance"])),
    }


def analyze_space(text: str, *, signed_in: bool = False) -> dict:
    if not text.strip():
        raise ValueError("Add some text before scanning.")
    token = hf_token() if signed_in else None
    if signed_in and not token:
        raise DetectorUnavailable(
            "Sign in with hf auth login on this server and retry."
        )
    session = uuid.uuid4().hex
    deadline = time.monotonic() + 120
    try:
        with httpx.Client(
            base_url=_API,
            # The HF proxy consumes this header without passing the credential to demo code.
            headers={"X-HF-Authorization": f"Bearer {token}"} if token else {},
            timeout=httpx.Timeout(35, connect=10),
            trust_env=False,
            follow_redirects=False,
        ) as client:
            # Select warms the CPU model before the GPU job. This stage only
            # needs a non-empty string. The actual passage is sent once, to run.
            selection = _call(
                client,
                session,
                0,
                [MODEL_ID, None, None, None, "Run", ".", None],
                deadline,
            )
            if (
                selection[4] != "Run"
                or [v["value"] for v in selection[:3]] != _SETTINGS
            ):
                raise DetectorUnavailable(
                    "The public Space could not load the expected FT-SAE model."
                )
            data = _call(
                client, session, 1, [MODEL_ID, *_SETTINGS, "Run", text, None], deadline
            )
        return _parse(text, data)
    except httpx.HTTPError:
        raise DetectorUnavailable(_UNAVAILABLE) from None
    except (
        TypeError,
        AttributeError,
        KeyError,
        IndexError,
        ValueError,
        OverflowError,
        RecursionError,
    ):
        raise DetectorUnavailable(
            "The public Space returned an unexpected result. Try local analysis instead."
        ) from None
