"""Synthetic Gradio 5.50 responses. Never submit test drafts to an external server."""

import json

import httpx
import pytest

from server import space
from server.detector import DetectorUnavailable


TEXT = "🌊 & sail\naway"
SEL = [{"value": v} for v in ("main", "logreg", 0.85)] + ["caption", "Run"]
VIEW = (
    '<div class="highlight-text card-box dscope">🌊 &amp;'
    '<span class="tok" data-a="53043:3.2,20:1.5"> sa</span>'
    '<span class="tok" data-a="53043:5.4">il</span><br>away</div>'
)
ROWS = {
    "53043": {"title": "53043: A &amp; B", "cf": 0.25, "ai": "0.89", "side": "ai"},
    "20": {"title": "20: A different feature", "cf": -0.3, "ai": "–", "side": "hu"},
    "21": {"title": "21: Unrendered whitespace", "cf": 0.2, "ai": "0.91", "side": "ai"},
}


def outcome(view=VIEW, rows=ROWS, score="75"):
    panel = (
        f'<text class="score" x="0">{score}</text><script type="application/json" '
        f'id="dscope-info">{json.dumps(rows)}</script>'
    )
    return ["Run", {}, {"value": view}, panel, None]


def mock_space(
    monkeypatch, *, selection=SEL, result=None, unavailable=False, expected_token=None
):
    jobs = []

    def respond(request):
        assert "authorization" not in request.headers
        assert request.headers.get("x-hf-authorization") == expected_token
        if unavailable:
            return httpx.Response(429, text="rate limit")
        if request.method == "POST":
            assert request.url.path.endswith("/queue/join")
            jobs.append(json.loads(request.content))
            return httpx.Response(200, json={"event_id": str(len(jobs))})
        assert request.url.path.endswith("/queue/data")
        assert request.url.params["session_hash"] == jobs[-1]["session_hash"]
        response = {
            "event_id": str(len(jobs)),
            "msg": "process_completed",
            "success": True,
            "output": {"data": selection if len(jobs) == 1 else result},
        }
        body = 'data: {"msg":"heartbeat"}\n\ndata: ' + json.dumps(response) + "\n\n"
        return httpx.Response(200, text=body)

    base = httpx.Client
    monkeypatch.setattr(
        space.httpx,
        "Client",
        lambda **kw: base(transport=httpx.MockTransport(respond), **kw),
    )
    return jobs


def test_space_alignment_multiple_features_and_session(monkeypatch):
    jobs = mock_space(monkeypatch, result=outcome())
    result = space.analyze_space(TEXT)
    assert len(jobs) == 2 and jobs[0]["session_hash"] == jobs[1]["session_hash"]
    assert TEXT not in jobs[0]["data"]
    assert jobs[1]["data"] == [
        space.MODEL_ID,
        "main",
        "logreg",
        0.85,
        "Run",
        TEXT,
        None,
    ]
    assert (
        result["score"] == 0.75
        and result["tokenCount"] is None
        and result["logit"] is None
    )
    negative, positive, no_range = result["features"]
    assert negative["id"] == "7_20" and "fidelity" not in negative
    assert negative["ranges"] == [{"start": 4, "end": 7, "activation": 1.5}]
    assert positive["ranges"] == [{"start": 4, "end": 9, "activation": 5.4}]
    assert positive["description"] == "A & B"
    assert positive["id"] == "22_3891" and positive["fidelity"] == 0.89
    assert no_range["ranges"] == []
    assert "<span" not in json.dumps(result)


@pytest.mark.parametrize(
    "data",
    [
        ["Edit", {}, {}, "<div>Quota</div>"],
        outcome(view=VIEW.replace("away", "")),
        outcome(view=VIEW.replace("away", "changed")),
        outcome(rows={}),
        outcome(score="101"),
        outcome(view=VIEW.replace("3.2", "nan")),
        outcome(view=VIEW.replace("away", "<script>away</script>")),
        outcome(rows={**ROWS, "20": {**ROWS["20"], "cf": 0.3}}),
        ["Run", None, {"value": VIEW}, "invalid metadata"],
    ],
)
def test_reject_invalid_or_partial_reply(monkeypatch, data):
    mock_space(monkeypatch, result=data)
    with pytest.raises(DetectorUnavailable) as exc:
        space.analyze_space(TEXT)
    assert TEXT not in str(exc.value)


def test_wrong_head_prevents_text_upload(monkeypatch):
    jobs = mock_space(monkeypatch, selection=[*SEL[:2], {"value": 0.7}, *SEL[3:]])
    with pytest.raises(DetectorUnavailable):
        space.analyze_space(TEXT)
    assert len(jobs) == 1 and TEXT not in jobs[0]["data"]


def test_quota_and_empty(monkeypatch):
    mock_space(monkeypatch, unavailable=True)
    with pytest.raises(DetectorUnavailable):
        space.analyze_space(TEXT)
    with pytest.raises(ValueError):
        space.analyze_space(" ")


@pytest.mark.parametrize("signed", [False, True])
def test_space_uses_proxy_auth_only_on_request(monkeypatch, signed):
    monkeypatch.setattr(space, "hf_token", lambda: "test-secret")
    mock_space(
        monkeypatch,
        result=outcome(),
        expected_token="Bearer test-secret" if signed else None,
    )
    assert space.analyze_space(TEXT, signed_in=signed)["score"] == 0.75


def test_quota_error_is_friendly_and_safe(monkeypatch):
    mock_space(
        monkeypatch,
        result=["Edit", {}, {}, "<div>ZeroGPU runs limit: private data</div>"],
    )
    with pytest.raises(DetectorUnavailable, match="refresh the scores") as err:
        space.analyze_space(TEXT)
    assert "private data" not in str(err.value) and "ZeroGPU" not in str(err.value)
