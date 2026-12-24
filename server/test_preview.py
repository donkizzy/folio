"""End-to-end suggestion gating with isolated inference providers."""

import json
import pytest
from fastapi.testclient import TestClient

from server import app, generation, preview, space
from server.detector import DetectorUnavailable
from server.test_app import response

client = TestClient(app.api)
EDIT = "/api/v1/suggest"
SOURCE = "We walked to the terminal in order to catch the boat."
TARGET = "We walked to the terminal to catch the boat."
DRAFT = "🌊 " + SOURCE + "\n\n" + SOURCE


def settings(text, score=0.64):
    return dict(response(text), score=score)


@pytest.fixture
def context(monkeypatch):
    seen, prompts = [], []

    def score(text):
        seen.append(text)
        return settings(text, 0.64 if text == DRAFT else 0.46)

    def chat(service, prompt, data, budget):
        prompts.append(data)
        if prompt == generation.COPYEDIT:
            return {"replacement": TARGET}
        return {"same_meaning": True, "same_voice": True}

    monkeypatch.setattr(app.detector, "analyze", score)
    monkeypatch.setattr(
        space, "analyze_space", lambda *a, **kw: pytest.fail("unexpected public scan")
    )
    monkeypatch.setattr(
        generation,
        "provider",
        lambda: generation.Provider("https://example.org", "mock", ""),
    )
    monkeypatch.setattr(generation, "complete", chat)
    resp = client.post("/api/v1/analyze", json={"revision": 4, "text": DRAFT})
    assert resp.status_code == 200
    edit = dict(
        text=DRAFT,
        mode="local",
        section=0,
        remote=True,
        revision=5,
        start=app.units(DRAFT) - app.units(SOURCE),
        end=app.units(DRAFT),
        receipt=resp.json()["receipt"],
        descriptions=["example"],
    )
    return edit, seen, prompts


@pytest.mark.parametrize("remote", [True, False])
def test_scans_only_temporary_draft_and_shows_comparison(context, remote):
    edit, seen, prompts = context
    r = client.post(EDIT, json=dict(edit, remote=remote))
    assert r.status_code == 200
    data = r.json()
    assert data["replacement"] == TARGET and data["revision"] == 5
    assert data["comparison"] == {"before": 0.64, "after": 0.46, "section": 0}
    assert seen == [DRAFT, "🌊 " + SOURCE + "\n\n" + TARGET]
    assert len(prompts) == (2 if remote else 0)
    if remote:
        assert prompts[0]["passage"] == SOURCE
        assert prompts[0]["before"] == "🌊 " + SOURCE + "\n\n"
    assert DRAFT not in edit["receipt"]


@pytest.mark.parametrize("score", [0.64, 0.63999, 0.73, float("nan"), -0.1, 1.1])
@pytest.mark.parametrize("remote", [True, False])
def test_no_candidate_leaks_for_invalid_or_non_improving_scores(
    monkeypatch, context, score, remote
):
    edit, _, _ = context
    monkeypatch.setattr(app.detector, "analyze", lambda t: settings(t, score))
    r = client.post(EDIT, json=dict(edit, remote=remote))
    assert r.status_code == 200 and r.json()["replacement"] is None
    assert TARGET not in r.text and "comparison" not in r.json()


@pytest.mark.parametrize(
    "changes",
    [
        {"mode": "space", "allowPublic": True},
        {"text": "A" + DRAFT},
        {"receipt": "invalid"},
        {"start": 1},
        {"section": 1},
    ],
)
def test_revoked_or_unrelated_baselines_never_start_work(context, changes):
    edit, seen, prompts = context
    r = client.post(EDIT, json={**edit, **changes})
    assert r.json()["replacement"] is None
    assert seen == [DRAFT] and not prompts


def test_isolated_signed_in_public_precheck(monkeypatch, context):
    edit, seen, prompts = context
    monkeypatch.setattr(app, "enable_space", True)

    def score(text, signed_in=False):
        assert signed_in
        seen.append(text)
        return settings(text, 0.38 if TARGET in text else 0.8)

    monkeypatch.setattr(space, "analyze_space", score)
    params = dict(mode="space", allowPublic=True, signedIn=True, text=DRAFT, revision=6)
    receipt = client.post("/api/v1/analyze", json=params).json()["receipt"]
    body = {**edit, **params, "receipt": receipt}
    assert client.post(EDIT, json=dict(body, allowPublic=False)).status_code == 403
    assert not prompts
    result = client.post(EDIT, json=body).json()
    assert result["comparison"]["after"] == 0.38 and result["replacement"] == TARGET
    assert seen[-1].endswith(TARGET)


def test_verification_failure_does_not_return_the_candidate(monkeypatch, context):
    edit, seen, _ = context

    def fail(text):
        raise DetectorUnavailable("private text and provider quota details")

    monkeypatch.setattr(app.detector, "analyze", fail)
    response = client.post(EDIT, json=edit)
    assert response.json()["replacement"] is None and response.json()["retry"]
    assert all(word not in response.text for word in (TARGET, "private", "quota"))


@pytest.mark.parametrize("missing", ["same_meaning", "same_voice"])
def test_semantic_veto_skips_detector(context, monkeypatch, missing):
    edit, seen, _ = context

    def fail(service, prompt, data, budget):
        if prompt == generation.COPYEDIT:
            return {"replacement": TARGET}
        return {"same_meaning": True, "same_voice": True, missing: False}

    monkeypatch.setattr(generation, "complete", fail)
    assert client.post(EDIT, json=edit).json()["replacement"] is None
    assert seen == [DRAFT]


def test_sections_must_remain_comparable_and_other_scores_must_not_rise():
    sections = [
        dict(settings(""), start=0, end=40),
        dict(settings(""), start=40, end=80),
    ]
    original = preview.baseline(
        "test", "space", preview.receipt("test", "space", sections)
    )
    first = dict(sections[0], score=0.5, end=37)
    second = dict(sections[1], start=37, end=77)
    assert preview.improves(original, [first, second], 0, -3) == {
        "before": 0.64,
        "after": 0.5,
        "section": 0,
    }
    for changed in (
        dict(second, score=0.641),
        dict(second, start=36),
        dict(second, model="other"),
        dict(second, tau=0.5),
    ):
        assert preview.improves(original, [first, changed], 0, -3) is None
    assert preview.improves(original, [first], 0, -3) is None


def test_local_emphasis_edits_do_not_bypass_style_gate(context, monkeypatch):
    edit, seen, prompts = context
    text = "What a relief!"
    monkeypatch.setattr(
        app.detector, "analyze", lambda t: pytest.fail("No preview scan expected")
    )
    token = preview.receipt(
        text, "local", [dict(settings(text), start=0, end=len(text))]
    )
    r = client.post(
        EDIT,
        json=dict(edit, remote=False, text=text, start=0, end=len(text), receipt=token),
    )
    assert r.json()["replacement"] is None and not prompts


ALT = "We walked to the terminal in order to board the boat."
THIRD = "We walked to the terminal to board the boat."
YES = {"same_meaning": True, "same_voice": True}


def batch(monkeypatch, values, scores, votes=None):
    calls = []
    scored = []

    def chat(service, prompt, data, budget):
        calls.append(data)
        if prompt == generation.COPYEDIT:
            return {"replacements": values}
        if prompt == generation.VERIFY:
            return YES
        assert prompt == generation.VERIFY_BATCH
        return votes if votes is not None else {key: YES for key in data["revisions"]}

    def score(text):
        assert text.startswith("🌊 " + SOURCE + "\n\n")
        revised = text.split("\n\n")[1]
        scored.append(revised)
        value = scores[revised]
        if value is None:
            raise DetectorUnavailable("private")
        return settings(text, value)

    monkeypatch.setattr(generation, "complete", chat)
    monkeypatch.setattr(app.detector, "analyze", score)
    return calls, scored


def test_recommends_lowest_verified_score_and_orders_remaining(context, monkeypatch):
    edit, _, _ = context
    calls, scored = batch(
        monkeypatch, [TARGET, ALT, THIRD], {TARGET: 0.53, ALT: 0.30, THIRD: 0.44}
    )
    r = client.post(EDIT, json=edit).json()
    assert len(calls) == 2 and calls[1]["original"] == SOURCE
    assert scored == [TARGET, ALT, THIRD]
    assert r["replacement"] == ALT and r["comparison"]["after"] == 0.30
    assert [choice["replacement"] for choice in r["alternatives"]] == [THIRD, TARGET]
    assert r["checked"] == 3 and r["incomplete"] is False


def test_semantic_veto_precedes_ranking_and_cannot_leak(context, monkeypatch):
    edit, _, _ = context
    votes = {
        "C": YES,
        "B": {**YES, "same_voice": False},
        "A": {**YES, "same_meaning": False},
    }
    _, scored = batch(
        monkeypatch, [TARGET, ALT, THIRD], {TARGET: 0.01, ALT: 0.02, THIRD: 0.44}, votes
    )
    r = client.post(EDIT, json=edit)
    assert scored == [THIRD] and r.json()["replacement"] == THIRD
    assert TARGET not in r.text and ALT not in r.text


def test_ties_prefer_smaller_change_and_exclude_regression(context, monkeypatch):
    edit, _, _ = context
    batch(monkeypatch, [THIRD, TARGET, ALT], {TARGET: 0.3, ALT: 0.7, THIRD: 0.3})
    r = client.post(EDIT, json=edit)
    assert r.json()["replacement"] == TARGET and ALT not in r.text
    assert r.json()["alternatives"][0]["replacement"] == THIRD


def test_malformed_mapping_withholds_all(context, monkeypatch):
    edit, _, _ = context
    _, scored = batch(
        monkeypatch, [TARGET, ALT], {TARGET: 0.4, ALT: 0.3}, {"A": YES, "X": YES}
    )
    r = client.post(EDIT, json=edit)
    assert not scored and r.json()["replacement"] is None


def test_partial_detector_failure_still_selects_verified_improvement(
    context, monkeypatch
):
    edit, _, _ = context
    _, scored = batch(
        monkeypatch, [TARGET, ALT, THIRD], {TARGET: 0.64, ALT: None, THIRD: 0.5}
    )
    r = client.post(EDIT, json=edit)
    assert scored == [TARGET, ALT, THIRD]
    assert r.json()["incomplete"] and r.json()["replacement"] == THIRD
    assert r.json()["alternatives"] == []
    assert all(item not in r.text for item in [TARGET, ALT, "private"])


def test_duplicate_or_sensitive_options_do_not_consume_scans(context, monkeypatch):
    edit, _, _ = context
    calls, scored = batch(
        monkeypatch,
        [TARGET, "  " + TARGET + " ", ALT.replace("We", "They")],
        {TARGET: 0.5},
    )
    assert client.post(EDIT, json=edit).json()["replacement"] == TARGET
    assert len(calls) == 2 and scored == [TARGET]


def test_bounded_batch_rejects_oversized_response(context, monkeypatch):
    edit, _, _ = context
    calls, scored = batch(monkeypatch, [TARGET, ALT, THIRD, SOURCE], {})
    assert client.post(EDIT, json=edit).json()["replacement"] is None
    assert len(calls) == 1 and not scored


def test_local_comparison_without_editor_calls(monkeypatch, context):
    edit, _, prompts = context
    text = "We walked to the terminal on a daily basis in order to catch the boat."
    token = preview.receipt(
        text, "local", [dict(settings(text), start=0, end=len(text))]
    )

    def score(value):
        return settings(value, 0.4 if "in order" not in value else 0.5)

    monkeypatch.setattr(app.detector, "analyze", score)
    data = client.post(
        EDIT,
        json=dict(edit, text=text, receipt=token, start=0, end=len(text), remote=False),
    ).json()
    assert data["replacement"] == text.replace("in order to", "to")
    assert data["alternatives"][0]["replacement"] == text.replace(
        "on a daily basis", "daily"
    )
    assert not prompts


def test_distinguish_service_outage_from_wording_rejection(monkeypatch, context):
    edit, seen, _ = context

    def fail(*args):
        raise ValueError("private text")

    monkeypatch.setattr(generation, "complete", fail)
    error = client.post(EDIT, json=edit)
    assert error.json()["unavailable"] is True and "private" not in error.text
    monkeypatch.setattr(generation, "complete", lambda *args: {"replacements": []})
    decline = client.post(EDIT, json=edit).json()
    assert decline["replacement"] is None and decline["unavailable"] is False
    assert seen == [DRAFT]


def test_multi_detector_tie_requires_explicit_mode(monkeypatch, context):
    edit, _, _ = context
    monkeypatch.setattr(app.detector, "analyze", lambda t: settings(t))
    assert client.post(EDIT, json=edit).json()["replacement"] is None
    assert client.post(EDIT, json=dict(edit, allowTie=True)).json()["replacement"] == TARGET
    monkeypatch.setattr(app.detector, "analyze", lambda t: settings(t, 0.641))
    assert client.post(EDIT, json=dict(edit, allowTie=True)).json()["replacement"] is None
