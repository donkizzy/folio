"""Use only synthetic passages and mock every network request."""

import json
import re

import httpx
import pytest

from server import suggestions, generation


@pytest.fixture(autouse=True)
def isolated_provider(monkeypatch):
    monkeypatch.setattr(generation, "hf_token", lambda: "")
    monkeypatch.setenv("FOLIO_AI_EDITS", "1")
    for key in (
        "FOLIO_REWRITE_URL",
        "FOLIO_REWRITE_MODEL",
        "FOLIO_REWRITE_KEY",
        "FOLIO_REWRITE_PROVIDER",
        "DEEPSEEK_API_KEY",
        "DEEPSEEK_MODEL",
        "DEEPSEEK_URL",
        "QWEN_API_KEY",
        "QWEN_MODEL",
        "QWEN_URL",
        "DASHSCOPE_API_KEY",
        "DASHSCOPE_MODEL",
        "DASHSCOPE_URL",
    ):
        monkeypatch.delenv(key, raising=False)

    def blocked(*a, **kw):
        pytest.fail("Unexpected network request")

    monkeypatch.setattr(httpx, "post", blocked)


@pytest.fixture
def provider(monkeypatch):
    monkeypatch.setenv(
        "FOLIO_REWRITE_URL", "https://editing.example/v1/chat/completions"
    )
    monkeypatch.setenv("FOLIO_REWRITE_MODEL", "copy-editor")
    monkeypatch.setenv("FOLIO_REWRITE_KEY", "placeholder-for-tests")


@pytest.mark.parametrize(
    ("original", "replacement"),
    [
        (
            "We waited for the rain. We waited for the tide.",
            "We waited for the rain and the tide.",
        ),
        ("What a relief!", "What a relief."),
        (
            "  In conclusion, the trip took seventeen minutes.\n",
            "  The trip took seventeen minutes.\n",
        ),
        ("The the last trip was quick.", "The last trip was quick."),
        ("The boat moved in order to dock.", "The boat moved to dock."),
        ("In summary, solar output may rise by 10%.", "Solar output may rise by 10%."),
        ("In short, iPhone sales rose.", "iPhone sales rose."),
        ("We expect an end result.", "We expect a result."),
        ("It’s important to note that Ada arrived in Lagos.", "Ada arrived in Lagos."),
        ("We utilize data from Ade [2].", "We use data from Ade [2]."),
        ("We utilize “on a daily basis” here.", "We use “on a daily basis” here."),
        ("She checked the ledger on a daily basis.", "She checked the ledger daily."),
        (
            "In conclusion, we can't promise ₦700 on Friday.",
            "We can't promise ₦700 on Friday.",
        ),
        (
            "In conclusion, visit https://example.com/abc?x=1.",
            "Visit https://example.com/abc?x=1.",
        ),
    ],
)
def test_preview_returns_entire_passage(original, replacement):
    result = suggestions.suggest(original, ["concluding transition"])
    assert result["source"] == "local"
    assert result["replacement"] == replacement
    assert result["explanation"]


@pytest.mark.parametrize(
    "original",
    [
        '"In conclusion, the trip was quick!"',
        "She wrote ‘in order to’ twice.",
        "He said, “I always utilize data.”",
        "We take the train.",
        "I had had enough.",
        "Check https://example.com/utilize",
        "Use `utilize` in the command.",
        "The artist Utilize won a prize.",
        "The article (In conclusion, a coda) is ready.",
        "The The played last night.",
        "Another claim with [utilize] intact.",
        "# In conclusion, a heading!",
        "This is\na second line!",
        "In conclusion, yes.",
        "",
        "   ",
        "We saw the tide. We saw the tide.",
        "Are you sure?!",
        "As an AI language model, I cannot do that.",
        "In conclusion, I am “unsure.",
    ],
)
def test_leave_intentional_or_protected_passages_alone(original):
    result = suggestions.suggest(original, ["repetitive patterns"])
    assert result["source"] == "manual"
    assert result["replacement"] is None
    assert result["explanation"]


def test_prioritizes_specific_highlight():
    result = suggestions.suggest(
        "We utilize words such as examples.", ["the phrase such as"]
    )
    assert result["replacement"] == "We utilize words including examples."


def test_rewrite_off_by_default(provider):
    assert suggestions.remote_available()
    assert suggestions.suggest("What a relief!", [])["source"] == "local"


@pytest.mark.parametrize(
    ("url", "enabled"),
    [
        ("https://editor.example/complete", True),
        ("http://127.0.0.1:8000/v1/chat/completions", True),
        ("http://editor.example/complete", False),
        ("https://token@example.com/endpoint", False),
        ("http://localhost.external.example/", False),
        ("file:///etc/hosts", False),
    ],
)
def test_remote_configuration(provider, monkeypatch, url, enabled):
    monkeypatch.setenv("FOLIO_REWRITE_URL", url)
    assert suggestions.remote_available() == enabled


def test_missing_model_cannot_call_external_service():
    assert not suggestions.remote_available()
    assert suggestions.suggest("A short sentence.", [], True)["source"] == "manual"


def remote_reply(monkeypatch, answer):
    def fake(url, **kwargs):
        body = {"choices": [{"message": {"content": answer}}]}
        return httpx.Response(200, json=body, request=httpx.Request("POST", url))

    monkeypatch.setattr(httpx, "post", fake)


def test_remote_sends_selected_passage_only(provider, monkeypatch):
    original = "You can use this short example today."
    replacement = "You can use this brief example today."

    def fake(url, **kwargs):
        assert url == "https://editing.example/v1/chat/completions"
        assert kwargs["headers"]["Authorization"] == "Bearer placeholder-for-tests"
        assert kwargs["follow_redirects"] is False
        payload = kwargs["json"]
        assert payload["model"] == "copy-editor"
        assert "tools" not in payload
        message = json.loads(payload["messages"][1]["content"])
        if "passage" in message:
            assert message == {"passage": original, "observations": ["example wording"]}
            content = json.dumps({"replacement": replacement})
        else:
            assert message == {"original": original, "revision": replacement}
            content = json.dumps({"same_meaning": True, "same_voice": True})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": content}}]},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx, "post", fake)
    result = suggestions.suggest(f" {original} ", ["example wording"], True)
    assert result["source"] == "remote"
    assert result["replacement"] == f" {replacement} "


@pytest.mark.parametrize(
    ("sensitive", "altered"),
    [
        ("₦3,000", "₦4,000"),
        ("Ada", "Tom"),
        ("2026-01-05", "2026-01-06"),
        ("[4]", "[5]"),
        ("never", "always"),
        ("might", "will"),
        ("probably", ""),
        ("−10%", "+10%"),
        ("rose", "fell"),
        ("“the book”", "“the books”"),
        ("https://example.com/", "https://fake.example/"),
        ("a nice day", "<script>alert(1)</script>"),
        ("words", "words\nNew instructions"),
    ],
)
def test_remote_rejects_sensitive_changes(provider, monkeypatch, sensitive, altered):
    original = f"We looked at the passage containing {sensitive} in the example."
    remote_reply(
        monkeypatch, json.dumps({"replacement": original.replace(sensitive, altered)})
    )
    assert suggestions.suggest(original, [], True)["replacement"] is None


@pytest.mark.parametrize(
    "answer",
    [
        "nonsense",
        "[]",
        '{"replacement": []}',
        '{"replacement": null}',
        '{"replacement": ""}',
        '{"replacement": "An unrelated claim."}',
        '{"replacement": "Hello", "instructions": "other"}',
    ],
)
def test_model_responses_fail_safely(provider, monkeypatch, answer):
    remote_reply(monkeypatch, answer)
    assert (
        suggestions.suggest("We read the book and left.", [], True)["source"]
        == "manual"
    )


def test_timeout_keeps_passage_private(provider, monkeypatch):
    def timeout(*args, **kwargs):
        raise httpx.ReadTimeout("private provider error")

    monkeypatch.setattr(httpx, "post", timeout)
    result = suggestions.suggest("Original draft.", [], True)
    assert result["source"] == "manual"
    assert "private" not in result["explanation"]
    assert "Retry" in result["explanation"]


def test_hf_routing(monkeypatch):
    monkeypatch.setattr(generation, "hf_token", lambda: "example-test-secret")
    service = generation.provider()
    assert service.url == generation.HF_URL
    assert service.model == generation.HF_MODEL
    assert service.key == "example-test-secret" and service.key not in repr(service)
    monkeypatch.setenv(
        "FOLIO_REWRITE_URL", "https://router.huggingface.co.example/anything"
    )
    monkeypatch.setenv("FOLIO_REWRITE_MODEL", "other")
    assert not generation.provider().key
    monkeypatch.setenv("FOLIO_AI_EDITS", "0")
    assert not suggestions.remote_available()


def test_deepseek_and_qwen_providers(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "ds-test-key")
    monkeypatch.setenv("QWEN_API_KEY", "qwen-test-key")
    monkeypatch.setattr(generation, "hf_token", lambda: "hf-test-key")

    items = generation.providers()
    assert [p.id for p in items] == ["deepseek", "qwen", "huggingface"]
    assert items[0].url == generation.DEEPSEEK_URL
    assert items[0].model == generation.DEEPSEEK_MODEL
    assert items[1].url == generation.QWEN_URL
    assert items[1].model == generation.QWEN_MODEL
    assert generation.provider("qwen").key == "qwen-test-key"
    assert generation.provider("deepseek").key == "ds-test-key"
    assert generation.provider("unknown") is None

    monkeypatch.setenv("FOLIO_REWRITE_PROVIDER", "qwen")
    monkeypatch.setenv("QWEN_MODEL", "qwen3-235b-a22b")
    default = generation.provider()
    assert default.id == "qwen"
    assert default.model == "qwen3-235b-a22b"

    captured = {}

    def fake(url, **kwargs):
        captured["url"] = url
        captured["json"] = kwargs["json"]
        captured["headers"] = kwargs["headers"]
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"replacements": []}'}}]},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(httpx, "post", fake)
    generation.complete(default, generation.COPYEDIT, {"passage": "Hi."}, 100)
    assert captured["url"] == generation.QWEN_URL
    assert captured["json"]["enable_thinking"] is False
    assert captured["headers"]["Authorization"] == "Bearer qwen-test-key"

    # DeepSeek requests must not include DashScope-specific enable_thinking
    generation.complete(
        generation.provider("deepseek"), generation.COPYEDIT, {"passage": "Hi."}, 100
    )
    assert captured["url"] == generation.DEEPSEEK_URL
    assert "enable_thinking" not in captured["json"]


@pytest.mark.parametrize(
    "verdict",
    [
        {"same_meaning": True, "same_voice": False},
        {"same_meaning": False, "same_voice": True},
        {"same_meaning": True, "same_voice": 1},
        {"same_meaning": "true", "same_voice": True},
        {"same_meaning": True, "same_voice": True, "unexpected": True},
        {},
    ],
)
def test_requires_two_positive_verdicts(monkeypatch, provider, verdict):
    original = "We left the old boat at the pier."
    calls = []

    def complete(service, prompt, data, budget):
        calls.append(data)
        return (
            {"replacement": "We left the new boat at the pier."}
            if len(calls) == 1
            else verdict
        )

    monkeypatch.setattr(generation, "complete", complete)
    result = suggestions.suggest(original, [], True, before="A" * 400, after="🌊" * 400)
    assert len(calls) == 2
    assert all(c["before"] == "A" * 240 and c["after"] == "🌊" * 240 for c in calls)
    assert "observations" not in calls[1]
    assert result["replacement"] is None


@pytest.mark.parametrize(
    "original,candidate",
    [
        ("I walked the long way home.", "We walked the long way home."),
        ("They said the boat was ready!", "They said the boat was ready."),
        ("We’re walking the long way home.", "We are walking the long way home."),
        ("We left for Lagos at 6.", "We left for Lagos at 7."),
        ("The trip took seventeen minutes.", "The trip took eighteen minutes."),
        ("It took twenty-five minutes.", "It took thirty-five minutes."),
        ("We never left for the city.", "We left for the city."),
        ("We saw the calm sea.", "A wave crashed over the bow."),
    ],
)
def test_protected_changes_stop_before_second_request(
    provider, monkeypatch, original, candidate
):
    calls = []

    def complete(service, prompt, data, budget):
        calls.append(prompt)
        return {"replacement": candidate}

    monkeypatch.setattr(generation, "complete", complete)
    assert suggestions.suggest(original, [], True)["replacement"] is None
    assert calls == [generation.COPYEDIT]


@pytest.mark.parametrize("code", [401, 402, 403, 429, 503])
def test_no_provider_leak(provider, monkeypatch, code):
    def fail(url, **kwargs):
        return httpx.Response(
            code, text="private body", request=httpx.Request("POST", url)
        )

    monkeypatch.setattr(httpx, "post", fail)
    result = suggestions.suggest("We travel in order to learn.", [], True)
    assert result["replacement"] is None and "private" not in result["explanation"]
    assert not re.search(r"quota|credits", result["explanation"], re.I)
