from fastapi.testclient import TestClient
import pytest
from server import app, space
from server.detector import DetectorUnavailable

client = TestClient(app.api)
scan = "/api/v1/analyze"


def response(text):
    return {
        "features": [
            {
                "importance": 0.3,
                "description": "example",
                "id": "7_37",
                "ranges": [{"start": 0, "end": app.units(text), "activation": 1}],
            }
        ],
        "score": 0.6,
        "logit": None,
        "bias": None,
        "threshold": None,
        "model": "test",
        "tau": 0.85,
        "tokenCount": None,
    }


def test_space_requires_explicit_consent(monkeypatch):
    monkeypatch.setattr(
        space, "analyze_space", lambda _: pytest.fail("unexpected public request")
    )
    assert (
        client.post(
            scan, json={"revision": 1, "mode": "space", "text": "private"}
        ).status_code
        == 403
    )
    monkeypatch.setattr(app, "enable_space", False)
    assert (
        client.post(
            scan,
            json={
                "revision": 1,
                "mode": "space",
                "allowPublic": True,
                "text": "private",
            },
        ).status_code
        == 403
    )


def test_public_mode(monkeypatch):
    monkeypatch.setattr(app, "enable_space", True)
    monkeypatch.setattr(space, "analyze_space", response)
    r = client.post(
        scan,
        json={
            "revision": 2,
            "mode": "space",
            "allowPublic": True,
            "text": "Hello there!",
        },
    )
    assert r.status_code == 200
    assert r.json()["revision"] == 2
    assert r.headers["cache-control"] == "no-store"
    assert r.json()["sections"][0]["score"] == 0.6


def test_local_error_does_not_leak_or_fall_back(monkeypatch):
    def unavailable(text):
        raise DetectorUnavailable("Offline")

    monkeypatch.setattr(
        space, "analyze_space", lambda _: pytest.fail("unexpected public request")
    )
    monkeypatch.setattr(app.detector, "analyze", unavailable)
    r = client.post(scan, json={"revision": 1, "text": "private"})
    assert r.status_code == 503 and "private" not in r.text
    assert "private" not in client.post(scan, json={"text": "private"}).text


def test_sections_with_unicode_and_line_breaks(monkeypatch):
    def smaller(text):
        if len(text) > 126:
            raise ValueError("1024 tokens exceeded")
        return response(text)

    monkeypatch.setattr(app.detector, "analyze", smaller)
    draft = ("🌊 Hello world.\n" * 14).strip()
    sections = app.analyze_draft(draft, "local")
    assert len(sections) == 2 and sections[-1]["end"] == app.units(draft)
    assert sections[0]["end"] == sections[1]["start"]
    assert sections[1]["features"][0]["ranges"][0]["start"] == sections[1]["start"]


def test_revision_and_edit():
    data = {"revision": 7, "passage": "In conclusion, the ferry came."}
    # A standalone passage without a baseline may never produce a recommendation.
    assert client.post("/api/v1/suggest", json=data).status_code == 422


def test_invalid_input():
    assert client.post(scan, json={"revision": 0, "text": "  "}).status_code == 422
    assert (
        client.post(
            scan,
            json={"revision": 0, "text": "ok"},
            headers={"Origin": "https://other.example"},
        ).status_code
        == 403
    )


def test_truncated_space_retries_exact_sections(monkeypatch):
    calls = []

    def remote(text):
        calls.append(text)
        if len(text) > 120:
            raise space.SpaceTruncated("Shorter")
        return response(text)

    monkeypatch.setattr(space, "analyze_space", remote)
    text = "first line is here.\n" * 9
    results = app.analyze_draft(text, "space")
    assert len(results) == 2 and "".join(calls[1:]) == text
    assert results[-1]["end"] == len(text)


def test_context_limit_and_private_status(monkeypatch):
    from server import generation

    monkeypatch.setattr(generation, "hf_token", lambda: "private-key")
    for name in (
        "FOLIO_REWRITE_URL",
        "FOLIO_REWRITE_KEY",
        "FOLIO_REWRITE_MODEL",
        "FOLIO_REWRITE_PROVIDER",
        "FOLIO_AI_EDITS",
        "DEEPSEEK_API_KEY",
        "QWEN_API_KEY",
        "DASHSCOPE_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)
    status = client.get("/api/v1/status")
    assert status.json()["rewriteModel"] == generation.HF_MODEL
    assert status.json()["rewriteHost"] == "router.huggingface.co"
    assert "private-key" not in status.text
    result = client.post(
        "/api/v1/suggest",
        json={
            "revision": 3,
            "passage": "I waited.",
            "before": "x" * 241,
            "remote": True,
        },
    )
    assert result.status_code == 422


def test_optional_basic_auth_and_proxy_origin(monkeypatch):
    import base64

    monkeypatch.setenv("FOLIO_ACCESS_PASSWORD", "s3cret")
    monkeypatch.setenv("FOLIO_ACCESS_USER", "tester")
    denied = client.get("/api/v1/status")
    assert denied.status_code == 401
    assert "Basic" in denied.headers["www-authenticate"]

    wrong = base64.b64encode(b"tester:nope").decode()
    assert (
        client.get("/api/v1/status", headers={"Authorization": f"Basic {wrong}"}).status_code
        == 401
    )

    good = base64.b64encode(b"tester:s3cret").decode()
    assert (
        client.get("/api/v1/status", headers={"Authorization": f"Basic {good}"}).status_code
        == 200
    )

    monkeypatch.delenv("FOLIO_ACCESS_PASSWORD", raising=False)
    monkeypatch.setenv("FOLIO_TRUST_PROXY", "1")
    monkeypatch.setattr(app, "enable_space", True)
    monkeypatch.setattr(space, "analyze_space", response)
    proxied = client.post(
        scan,
        json={"revision": 1, "mode": "space", "allowPublic": True, "text": "Hello!"},
        headers={
            "Origin": "https://demo.trycloudflare.com",
            "X-Forwarded-Host": "demo.trycloudflare.com",
        },
    )
    assert proxied.status_code == 200


def test_status_lists_deepseek_and_qwen_without_leaking_keys(monkeypatch):
    from server import generation

    monkeypatch.setattr(generation, "hf_token", lambda: "")
    for name in ("FOLIO_REWRITE_URL", "FOLIO_REWRITE_KEY", "FOLIO_REWRITE_MODEL", "FOLIO_REWRITE_PROVIDER"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("DEEPSEEK_API_KEY", "ds-secret-123")
    monkeypatch.setenv("QWEN_API_KEY", "qwen-secret-456")

    status = client.get("/api/v1/status")
    assert status.status_code == 200
    body = status.json()
    assert body["rewriteHost"] == "api.deepseek.com"
    assert body["rewriteModel"] == "deepseek-chat"
    assert [p["id"] for p in body["rewriteProviders"]] == ["deepseek", "qwen"]
    assert "ds-secret-123" not in status.text
    assert "qwen-secret-456" not in status.text
