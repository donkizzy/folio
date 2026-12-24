"""Local tests. The integration test creates a tiny offline model in tmp_path."""

import json
from types import SimpleNamespace

import pytest

from server.detector import (
    MAX_TOKENS,
    MODEL_ID,
    REVISION,
    Detector,
    DetectorUnavailable,
    _offsets,
    _ranges,
    _result,
)


class StubTokenizer:
    def __call__(self, text, **kwargs):
        if isinstance(text, list):
            return {"input_ids": [self(text[0])["input_ids"]]}
        return {
            "input_ids": [2] + [ord(c) for c in text],
            "offset_mapping": [(0, 0)] + [(i, i + 1) for i in range(len(text))],
        }


def test_utf16_repeated_words_and_emoji():
    text = "🌊 go go"
    offsets = _offsets(StubTokenizer(), text)
    assert offsets[1] == (0, 2)
    assert _ranges(offsets, [(0, 2.0), (3, 0.75), (4, 0.3), (6, 0.3), (7, 0.9)]) == [
        {"start": 3, "end": 5, "activation": 0.75},
        {"start": 6, "end": 8, "activation": 0.9},
    ]


def test_duplicate_byte_fallback_and_synthetic_tokens():
    assert _ranges([(0, 0), (0, 2), (0, 2)], [(0, 3), (1, 1), (2, 2)]) == [
        {"start": 0, "end": 2, "activation": 2}
    ]
    with pytest.raises(DetectorUnavailable):
        _ranges([(0, 1)], [(1, 1)])


def test_overlength_is_never_truncated():
    tokenizer = StubTokenizer()
    assert len(_offsets(tokenizer, "a" * (MAX_TOKENS - 1))) == MAX_TOKENS
    with pytest.raises(ValueError, match="1,025"):
        _offsets(tokenizer, "a" * MAX_TOKENS)


def test_unaligned_token_ids_are_rejected():
    class Changed(StubTokenizer):
        def __call__(self, text, **kwargs):
            if isinstance(text, list):
                return {"input_ids": [[2, 42]]}
            return super().__call__(text, **kwargs)

    with pytest.raises(DetectorUnavailable):
        _offsets(Changed(), "x")


def test_all_signed_contributions_and_fidelity():
    fid = 2 * 16_384 + 1175
    features = [
        SimpleNamespace(
            id=fid, importance=0.45, description="Repetition", highlights=[(1, 2)]
        ),
        SimpleNamespace(
            id=0, importance=-0.35, description=None, highlights=[(0, 0.1)]
        ),
    ]
    out = SimpleNamespace(logit=0, bias=-0.1, features=features, p_ai=0.5)
    table = {fid: {"correlation": [0.91, 1e-6]}}
    result = _result(out, table, [(0, 0), (4, 8)], 0.85, 0.5)
    assert result["features"][0]["id"] == "17_1175"
    assert result["features"][0]["fidelity"] == 0.91
    assert result["features"][1]["importance"] == -0.35
    assert result["features"][1]["ranges"] == []
    out.bias = 20
    with pytest.raises(DetectorUnavailable, match="reconcile"):
        _result(out, table, [], 0.85, 0.5)


def test_missing_snapshot_never_substitutes_demo(monkeypatch, tmp_path):
    monkeypatch.setenv("FOLIO_MODEL_DIR", str(tmp_path))
    detector = Detector()
    assert not detector.status()["ready"]
    with pytest.raises(ValueError):
        detector.analyze("  ")
    with pytest.raises(DetectorUnavailable, match="download"):
        detector.analyze("A draft.")
    monkeypatch.delenv("FOLIO_MODEL_DIR")
    monkeypatch.setenv("HF_HUB_CACHE", str(tmp_path))
    assert (
        Detector().root
        == tmp_path / "models--liamdugan--detector-scope" / "snapshots" / REVISION
    )


def test_real_detectorscope_api_against_tiny_local_checkpoint(monkeypatch, tmp_path):
    """Exercise loaders, hooks, scoring and offset projection without any network."""
    torch = pytest.importorskip("torch")
    pytest.importorskip("detectorscope")
    from safetensors.torch import save_file, save_model
    from detectorscope import AuditableDetector
    from tokenizers import Tokenizer, models, pre_tokenizers
    from transformers import Gemma2Config, Gemma2ForCausalLM, PreTrainedTokenizerFast

    monkeypatch.setenv("FOLIO_MODEL_DIR", str(tmp_path))
    monkeypatch.setenv("FOLIO_TAU", "0.85")
    monkeypatch.setenv("FOLIO_DEVICE", "cpu")
    monkeypatch.setenv("FOLIO_DTYPE", "float32")
    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    extractor = tmp_path / "extractor"
    vocab = {"<unk>": 0, "<pad>": 1, "go": 2, "🌊": 3}
    tok = Tokenizer(models.WordLevel(vocab, unk_token="<unk>"))
    tok.pre_tokenizer = pre_tokenizers.Whitespace()
    PreTrainedTokenizerFast(
        tokenizer_object=tok, pad_token="<pad>", unk_token="<unk>"
    ).save_pretrained(extractor)
    cfg = Gemma2Config(
        vocab_size=8,
        hidden_size=8,
        intermediate_size=16,
        num_hidden_layers=24,
        num_attention_heads=2,
        num_key_value_heads=1,
        head_dim=4,
        pad_token_id=1,
        max_position_embeddings=1024,
        sliding_window=512,
    )
    Gemma2ForCausalLM(cfg).save_pretrained(extractor, max_shard_size="16KB")
    params = {
        "base_model": None,
        "d_model": 8,
        "hook_points": [f"model.layers.{i}" for i in (8, 14, 18, 23)],
    }
    model = AuditableDetector(**params)
    with torch.no_grad():
        for sae in model.saes:
            sae.W_enc.zero_()
            sae.b_enc[0] = 1
    save_model(model, tmp_path / "model.safetensors")
    (tmp_path / "config.json").write_text(json.dumps(params))
    (tmp_path / "features.jsonl").write_text(
        json.dumps({"id": 0, "description": {"terse": "Example"}})
    )
    (tmp_path / "heads").mkdir()
    weights = torch.zeros(1, 65536)
    weights[0, 0], weights[0, 16384] = 0.75, -0.25
    save_file(
        {"weight": weights, "bias": torch.tensor([-0.25])},
        tmp_path / "heads/logreg_tau0.85.safetensors",
        metadata={"threshold": "0.5"},
    )
    detector = Detector()
    assert detector.status()["ready"] and not detector.status()["loaded"]
    text = "🌊 go go"
    result = detector.analyze(text)
    assert detector.status()["loaded"]
    assert result["threshold"] == 0.5 and result["logit"] == 0.25
    assert result["model"] == MODEL_ID
    assert result["features"][0]["ranges"][-1] == {
        "start": 6,
        "end": 8,
        "activation": 1.0,
    }
    assert not detector._model.extractor.captured_activation
    reference = detector._model(text, return_highlights=True)
    assert result["score"] == reference.p_ai
    assert [feature["importance"] for feature in result["features"]] == [
        f.importance for f in reference.features
    ]
