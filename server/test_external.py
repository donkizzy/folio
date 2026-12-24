import httpx
import pytest
from fastapi.testclient import TestClient
from server import app, external

client = TestClient(app.api)
URL = "/api/v1/external"
BODY = {"text": "Private manuscript", "provider": "gptzero", "consent": True}
GPT = {
    "version": "v5",
    "documents": [{
        "class_probabilities": {"ai": 0.2, "mixed": 0.7, "human": 0.1},
        "predicted_class": "mixed", "confidence_category": "medium"
    }],
}
PANGRAM = {
    "version": "4.1", "stage": "STAGE_SUCCESS", "text": BODY["text"],
    "headline": "AI", "fraction_ai": 1, "fraction_ai_assisted": 0, "fraction_human": 0,
}


def test_disabled_and_consent(monkeypatch):
    monkeypatch.delenv("GPTZERO_API_KEY", raising=False)
    assert client.post(URL, json=BODY).status_code == 503
    monkeypatch.setenv("GPTZERO_API_KEY", "dummy-secret")
    status = client.get("/api/v1/status")
    assert "gptzero" in status.json()["providers"] and "dummy-secret" not in status.text
    assert client.post(URL, json=dict(BODY, consent=False)).status_code == 422
    assert client.post(URL, json=dict(BODY, provider="other")).status_code == 422
    assert client.post(URL, json=BODY, headers={"origin": "https://other.test"}).status_code == 403


@pytest.mark.parametrize("provider", ["gptzero", "pangram"])
def test_full_request(monkeypatch, provider):
    import json
    original = httpx.AsyncClient
    monkeypatch.setenv(external.KEYS[provider], "dummy-secret")
    calls = []

    def handle(req):
        calls.append(str(req.url))
        assert req.headers["x-api-key"] == "dummy-secret"
        if provider == "gptzero":
            assert str(req.url) == external.GPTZERO
            assert json.loads(req.content) == {"document": BODY["text"]}
            return httpx.Response(200, json=GPT)
        if req.method == "POST":
            assert str(req.url) == external.PANGRAM
            assert json.loads(req.content) == {"text": BODY["text"], "public_dashboard_link": False}
            return httpx.Response(200, json={"task_id": "test-id"})
        assert str(req.url) == external.PANGRAM + "/test-id"
        if len(calls) == 2:
            return httpx.Response(200, json={"stage": "STAGE_PREPROCESSING", "task_id": "test-id"})
        return httpx.Response(200, json=PANGRAM)

    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: original(transport=httpx.MockTransport(handle), **kw))
    result = client.post(URL, json=dict(BODY, provider=provider))
    assert result.status_code == 200 and result.json()["provider"] == provider
    assert BODY["text"] not in result.text and "dummy-secret" not in result.text
    assert result.json()["middle"] == (0.7 if provider == "gptzero" else 0)
    assert len(calls) == (1 if provider == "gptzero" else 3)


@pytest.mark.parametrize("patch", [
    {"fraction_ai": True}, {"fraction_ai": 2}, {"fraction_ai": 0.5},
    {"text": "other"}, {"version": ""}, {"stage": "STAGE_FAILED"},
])
def test_incomplete_results(patch):
    with pytest.raises(ValueError):
        external.normalize("pangram", dict(PANGRAM, **patch), BODY["text"])


def test_private_provider_failure(monkeypatch):
    async def failed(*_):
        raise ValueError("private manuscript or key")
    monkeypatch.setenv("GPTZERO_API_KEY", "test")
    monkeypatch.setattr(external, "detect", failed)
    result = client.post(URL, json=BODY)
    assert result.status_code == 503 and "private" not in result.text
