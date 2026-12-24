"""Folio's stateless review API and same-origin client."""

from __future__ import annotations

import asyncio
import base64
import hmac
import os
from pathlib import Path
from urllib.parse import urlsplit
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, ConfigDict

from .detector import Detector, DetectorUnavailable
from .space import SpaceTruncated
from .suggestions import candidates, remote_available
from . import external, preview
from .generation import provider, providers, hf_token

api = FastAPI(title="Folio", docs_url=None, redoc_url=None)
detector = Detector()
slots = asyncio.Semaphore(3)
enable_space = os.getenv("FOLIO_PUBLIC_SPACE", "1") == "1"


def _authorized(request: Request) -> bool:
    password = os.getenv("FOLIO_ACCESS_PASSWORD", "")
    if not password:
        return True
    expected_user = os.getenv("FOLIO_ACCESS_USER", "folio")
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "basic" or not token:
        return False
    try:
        decoded = base64.b64decode(token, validate=True).decode("utf-8")
    except Exception:
        return False
    user, sep, supplied = decoded.partition(":")
    if not sep:
        return False
    return hmac.compare_digest(user, expected_user) and hmac.compare_digest(
        supplied, password
    )


def _allowed_origin(request: Request) -> bool:
    origin = request.headers.get("origin")
    if not origin:
        return True
    netloc = urlsplit(origin).netloc
    hosts = {request.headers.get("host")}
    if os.getenv("FOLIO_TRUST_PROXY") == "1":
        forwarded = request.headers.get("x-forwarded-host", "")
        if forwarded:
            hosts.add(forwarded.split(",")[0].strip())
    return netloc in hosts


@api.middleware("http")
async def guard(request: Request, call_next):
    if not _authorized(request):
        return Response(
            status_code=401,
            headers={
                "WWW-Authenticate": 'Basic realm="Folio", charset="UTF-8"',
                "Cache-Control": "no-store",
            },
        )
    if request.method == "POST":
        if not _allowed_origin(request):
            return JSONResponse(
                {"detail": "Open Folio in its own tab to scan."}, status_code=403
            )
        if (
            request.headers.get("content-type", "").split(";")[0].lower()
            != "application/json"
        ):
            return JSONResponse({"detail": "Use JSON."}, status_code=415)
        if (
            not request.headers.get("content-length", "").isdigit()
            or int(request.headers["content-length"]) > 512_000
        ):
            return JSONResponse({"detail": "Send a shorter passage."}, status_code=413)
    response = await call_next(request)
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'"
    )
    if request.url.path.startswith("/api"):
        response.headers["Cache-Control"] = "no-store"
    return response


@api.exception_handler(RequestValidationError)
async def validation_failure(request, exc):
    # Pydantic's default error includes user input.
    return JSONResponse(
        {"detail": "Check the text and its length, then try again."}, status_code=422
    )


class Scan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=30000)
    revision: int = Field(ge=0)
    mode: Literal["local", "space"] = "local"
    allowPublic: bool = False
    signedIn: bool = False


class Edit(Scan):
    receipt: str = Field(min_length=1, max_length=16000)
    start: int = Field(ge=0)
    end: int = Field(gt=0)
    section: int = Field(ge=0, lt=16)
    descriptions: list[str] = Field(default_factory=list, max_length=20)
    remote: bool = False
    allowTie: bool = False
    rewriteProvider: str | None = Field(default=None, max_length=40)


@api.get("/api/v1/status")
def status():
    editor = provider()
    available = providers()
    return {
        **detector.status(),
        "providers": external.available(),
        "publicSpace": enable_space,
        "spaceAccount": enable_space and bool(hf_token()),
        "rewriteHost": editor.host if editor else None,
        "rewriteModel": editor.model if editor else None,
        "rewriteProviders": [
            {
                "id": item.id,
                "label": item.label or item.host or item.id,
                "host": item.host,
                "model": item.model,
            }
            for item in available
        ],
    }


class ExternalCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")
    provider: external.Provider
    text: str = Field(min_length=1, max_length=30000)
    consent: Literal[True]


@api.post("/api/v1/external")
async def external_check(body: ExternalCheck):
    if body.provider not in external.available():
        raise HTTPException(503, "Detector key unavailable. Use website entry instead.")
    if units(body.text) > 30000 or not body.text.strip():
        raise HTTPException(422, "Check the length of this draft.")
    if slots.locked():
        raise HTTPException(429, "The detector is busy. Please retry.")
    async with slots:
        try:
            return await external.detect(body.provider, body.text)
        except Exception:
            raise HTTPException(503, "No usable detector result. Check access and quota.") from None


def units(text):
    return len(text.encode("utf-16-le")) // 2


def split(text):
    """Prefer paragraph/sentence boundaries. Do not drop even one separator."""
    mid = len(text) // 2
    for delimiter in ("\n\n", "\n", ". ", " "):
        positions = (
            text.rfind(delimiter, len(text) // 3, mid + 1),
            text.find(delimiter, mid, 2 * len(text) // 3),
        )
        ends = [pos + len(delimiter) for pos in positions if pos > 0]
        if ends:
            mid = min(ends, key=lambda end: abs(end - mid))
            break
    return text[:mid], text[mid:]


def analyze_draft(text, mode, signed_in=False):
    if mode == "space":
        from .space import analyze_space

        def run(part):
            return (
                analyze_space(part, signed_in=True)
                if signed_in
                else analyze_space(part)
            )

    else:
        run = detector.analyze
    pending, sections, start = [text], [], 0
    while pending:
        part = pending.pop()
        try:
            result = run(part)
        except (ValueError, SpaceTruncated) as exc:
            if (
                len(part) < 128
                or not isinstance(exc, SpaceTruncated)
                and not any(
                    k in str(exc).lower() for k in ("token", "long", "limit", "shorter")
                )
            ):
                raise
            if len(sections) + len(pending) >= (3 if mode == "space" else 15):
                raise ValueError(
                    "Too many sections. Split your draft into shorter documents and retry."
                ) from None
            a, b = split(part)
            if not a.strip() or not b.strip():
                raise ValueError(
                    "Remove excess blank space or scan a shorter passage."
                ) from None
            pending.extend([b, a])
            continue
        end = start + units(part)
        for f in result["features"]:
            for r in f["ranges"]:
                r["start"] += start
                r["end"] += start
        sections.append(dict(result, start=start, end=end))
        start = end
    return sections


@api.post("/api/v1/analyze")
async def analyze(body: Scan):
    if not body.text.strip():
        raise HTTPException(422, "Add text to start a review.")
    if body.mode == "space" and not (body.allowPublic and enable_space):
        raise HTTPException(403, "Public analysis requires your permission.")
    if slots.locked():
        raise HTTPException(429, "The detector is busy. Please retry in a moment.")
    async with slots:
        try:
            sections = await run_in_threadpool(
                analyze_draft, body.text, body.mode, body.signedIn
            )
            return {
                "revision": body.revision,
                "mode": body.mode,
                "sections": sections,
                "receipt": preview.receipt(body.text, body.mode, sections),
            }
        except DetectorUnavailable as exc:
            raise HTTPException(503, str(exc)) from None
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from None
        except Exception:
            raise HTTPException(
                503, "Analysis failed. Your draft is safe. Retry or switch models."
            ) from None


@api.post("/api/v1/suggest")
async def edit(body: Edit, request: Request):
    def withheld(message, retry=False, unavailable=False):
        return {
            "revision": body.revision,
            "replacement": None,
            "source": "manual",
            "explanation": message,
            "retry": retry,
            "unavailable": unavailable,
        }

    if body.mode == "space" and not (body.allowPublic and enable_space):
        raise HTTPException(403, "Approve a draft check before requesting suggestions.")
    try:
        original = preview.baseline(body.text, body.mode, body.receipt)
        left, passage, right = preview.split_passage(body.text, body.start, body.end)
        section = original[body.section]
        if not section[0] <= body.start < body.end <= section[1]:
            raise ValueError()
    except (ValueError, IndexError):
        return withheld("Recheck your draft to refresh suggestions.", unavailable=True)
    if not body.allowTie and section[-1] * 100 < 0.5:
        return withheld(
            "The AI score is already at 0%. Keep this wording or edit it yourself."
        )
    if body.remote and not remote_available(body.rewriteProvider):
        return withheld(
            "AI editing is unavailable right now. You can still edit this passage.",
            unavailable=True,
        )
    unavailable = "We couldn’t finish checking these edits. Your draft is unchanged."
    if slots.locked():
        return withheld(unavailable, True, unavailable=True)
    options, reason, failed = await run_in_threadpool(
        candidates,
        passage,
        body.descriptions,
        body.remote,
        before=left[-240:],
        after=right[:240],
        provider_id=body.rewriteProvider,
    )
    if not options:
        return withheld(reason, body.remote, unavailable=failed)
    verified = []
    checked = 0
    incomplete = False
    # Run one copy at a time. The original is always the baseline, including
    # when a previous candidate improved it. Do not compound the proposed edits.
    for proposal in options:
        if await request.is_disconnected():
            return withheld(unavailable, True, unavailable=True)
        replacement = proposal["replacement"]
        temporary = left + replacement + right
        if units(temporary) > 30000 or temporary == body.text:
            continue
        if slots.locked():
            incomplete = True
            break
        async with slots:
            try:
                candidate = await run_in_threadpool(
                    analyze_draft, temporary, body.mode, body.signedIn
                )
                comparison = preview.improves(
                    original,
                    candidate,
                    body.section,
                    units(replacement) - units(passage),
                    allow_tie=body.allowTie,
                )
                checked += 1
            except Exception:
                # A provider error may contain private text. A failed edit
                # cannot displace a previously verified one.
                incomplete = True
                continue
        if comparison is not None:
            verified.append({**proposal, "comparison": comparison})
    if not verified:
        if incomplete:
            return withheld(unavailable, True, unavailable=True)
        return withheld(
            "No edit kept DetectorScope scores level or lower." if body.allowTie else
            "None of the edits showed a lower AI score. Keep your wording or revise it yourself.",
            body.remote,
        )
    ordered = preview.rank(passage, verified)
    return {
        **ordered[0],
        "revision": body.revision,
        "alternatives": ordered[1:],
        "checked": checked,
        "incomplete": incomplete,
    }


dist = Path(__file__).resolve().parent.parent / "dist"
if dist.is_dir():
    api.mount("/", StaticFiles(directory=dist, html=True), name="client")
