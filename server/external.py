"""Optional document checks. API keys and raw provider responses stay on the server."""

import asyncio
import math
import os
import re
from typing import Literal

import httpx

Provider = Literal["gptzero", "pangram"]
KEYS = {"gptzero": "GPTZERO_API_KEY", "pangram": "PANGRAM_API_KEY"}
PANGRAM = "https://text.external-api.pangram.com/task"
GPTZERO = "https://api.gptzero.me/v2/predict/text"


def available():
    return [name for name, key in KEYS.items() if os.getenv(key, "").strip()]


def normalize(provider: Provider, data: dict, text: str) -> dict:
    version = data["version"]
    if not isinstance(version, str) or not version.strip() or len(version) > 100:
        raise ValueError
    if provider == "gptzero":
        [doc] = data["documents"]
        scores = doc["class_probabilities"]
        values = (scores["ai"], scores["mixed"], scores["human"])
        label = doc["predicted_class"]
        if label not in ("ai", "mixed", "human"):
            raise ValueError
        confidence = doc.get("confidence_category")
        if confidence not in ("high", "medium", "low", None):
            raise ValueError
    else:
        if data["stage"] != "STAGE_SUCCESS" or data["text"] != text:
            raise ValueError
        values = (data["fraction_ai"], data["fraction_ai_assisted"], data["fraction_human"])
        label = data["headline"]
        if not isinstance(label, str) or not label.strip() or len(label) > 120:
            raise ValueError
        confidence = None  # Pangram reports confidence at the segment level.
    if not all(type(v) in (int, float) and 0 <= v <= 1 for v in values):
        raise ValueError
    if not math.isclose(sum(values), 1.0, abs_tol=0.001):
        raise ValueError
    return dict(provider=provider, version=version, label=label, confidence=confidence,
                ai=values[0], middle=values[1], human=values[2])


async def detect(provider: Provider, text: str):
    key = os.environ[KEYS[provider]].strip()
    async with asyncio.timeout(60), httpx.AsyncClient(
        headers={"x-api-key": key}, trust_env=False, follow_redirects=False, timeout=30
    ) as client:
        if provider == "gptzero":
            result = await client.post(GPTZERO, json={"document": text})
            return normalize(provider, result.raise_for_status().json(), text)
        result = await client.post(PANGRAM, json={"text": text, "public_dashboard_link": False})
        task = result.raise_for_status().json()["task_id"]
        if not isinstance(task, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", task):
            raise ValueError
        while True:
            await asyncio.sleep(1)
            result = await client.get(f"{PANGRAM}/{task}")
            data = result.raise_for_status().json()
            stage = data["stage"]
            if stage == "STAGE_SUCCESS":
                return normalize(provider, data, text)
            if stage == "STAGE_FAILED" or data.get("task_id") != task:
                raise ValueError
