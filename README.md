---
title: Folio
sdk: docker
app_port: 7860
---
# Folio

A private-by-default writing workspace for reviewing signals from DetectorScope. Start with **Use my text**, paste English prose, then **Check draft**. The saved example is an actual result for the included fictional text, captured from the authors’ Space. It is never substituted for a scan.

## Run on this Mac

The installed project includes the Node packages, production build and Python environment. In the project directory, run `npm start` and visit [Folio](http://127.0.0.1:8765). Use `PORT=9000 npm start` to choose another port. Stop with Ctrl+C. After client edits, rebuild with `npm run build`. For hot reload, run `npm run dev` in a second terminal while the API runs on 8765.

### Fresh checkout

Use Node 24 or newer, Python 3.11 and uv. On macOS or Linux:

```sh
npm ci
uv venv --python 3.11
uv pip install --python .venv/bin/python -r requirements.txt
npm run build
npm start
```

The optional requirements-macos.lock records the installed Apple Silicon test environment. Use requirements.txt for other platforms. To run only the hosted demo connection without local torch, install requirements-web.txt instead.

## Choose a detector

- **Hugging Face.** No separate GPU or API key is needed for the public demo. Folio uses the authors’ [ZeroGPU Space](https://huggingface.co/spaces/liamdugan/detector-scope-demo) with general-domain FT-SAE, logistic head, tau 0.85. Consent is per draft, including automatic rechecks. No user text goes to the Space before consent. The public service can cache recent submissions. Never send private or confidential writing. It has shared quotas and returns rounded scores. On this Mac, **Check with my Hugging Face account** allows the detector to use the signed-in account for this draft. It is off by default. Folio uses the [Hugging Face proxy header](https://huggingface.co/docs/hub/spaces-agents) for signed-in checks. Eligible plans may spend [prepaid credits](https://huggingface.co/docs/hub/spaces-zerogpu) after the daily allowance runs out. If scoring is unavailable, the draft remains editable and Folio offers a retry without displaying the provider's raw error. Its Gradio response format can change. If the result is missing, truncated or cannot be matched to the exact source, Folio either checks smaller sections or reports an incomplete scan. It never silently substitutes a word-count heuristic.
- **Local.** To download or resume the approximately 11.8 GB pinned [model](https://huggingface.co/liamdugan/detector-scope), run `.venv/bin/python -m scripts.download`. The installer uses the Hugging Face cache and verifies large files. The UI checks availability every 18 seconds. Select Local model after the download finishes. The server loads once per process on the first check. It prefers CUDA, then Apple MPS, then CPU. Set `FOLIO_DEVICE=cpu` before starting if MPS is unsupported. Memory consumption and latency depend on model precision and hardware. Set `FOLIO_PUBLIC_SPACE=0` to disable remote analysis entirely.
- **Private hosting.** The Dockerfile serves Folio on 7860 with CPU PyTorch. Mount the complete model snapshot read-only and set FOLIO_MODEL_DIR to its directory inside the container. On a private [Docker Space](https://huggingface.co/docs/hub/spaces-sdks-docker), mount the model or supply the snapshot using persistent storage. For CUDA, install the appropriate CUDA torch build and set FOLIO_DEVICE=cuda. The container does not download the weights at startup. Use a private deployment with access control, TLS, rate limits and a data-retention policy. The bundled app is for a local single-writer session. Do not expose an unauthenticated service publicly.

## Review and correction

The title is export metadata. The body uses UTF-16 offsets in the browser. Each amber passage groups positive evidence within a sentence, including closely repeated openings. Opposing features are available in View model evidence. F8 and Shift+F8 move between highlights in the editor. Preview an edit, change it manually or mark a group as intentionally kept. Use Undo and Redo for both decisions and edits.

A change invalidates the prior score. Automatic rechecks start after an accepted revision or a pause in typing after a scan, subject to permission. Old responses cannot replace a newer draft. Kept passages survive if their mapped text and feature identity still match. Review completes when no current item remains undecided. That is independent of the displayed score. Scores are a model’s two complementary class estimates, never proportions of authored words or proof of origin. The public score is rounded to the nearest percentage point. The model can be wrong, particularly for short, mixed or unfamiliar text. Never use it for decisions about individuals.

Folio supports plain UTF-8 .txt and paste. The body limit is 30,000 UTF-16 units. The model has a 1,024-token window including special tokens. More than one window is shown as independent scores with no invented whole-draft average. Extremely long or dense drafts may need manual division beyond four Space sections or sixteen local sections. Download your draft and review summaries before reloading or closing. This version has no cloud saves or user accounts.

### Fix all

Open **Fix all detectors** under Writing signals to add GPTZero, Pangram or both. They start off for each newly opened draft. The original DetectorScope-only mode remains available. The short-draft notice below 100 words is a caution, not a hard limit.

- **Enter website scores** pauses the run for each required result. Copy the exact body into the linked service. Enter the displayed model version, verdict, and all three percentages. Record confidence when available. These entries are self-reported. Stop if the site does not return a complete scan.
- **Use API** becomes available for each provider after you export its server environment variable and restart Folio. See [GPTZero API setup](https://docs.gptzero.me/quickstart/) for `GPTZERO_API_KEY` and [Pangram REST setup](https://pangram.readthedocs.io/en/latest/api/rest.html) for `PANGRAM_API_KEY`. Never put keys in the browser or commit them. Folio does not load .env automatically. The API confirmation is separate from permissions for Hugging Face and the editor. Each provider receives the full draft once when the first candidate qualifies, then the entire body for each qualifying alternative. Each check can cost credits. No public Pangram link is requested.

When extra checks are on, Folio tests only suggestions that pass the existing wording and voice checks. It discards candidates that increase any DetectorScope score or change the split. A level score is allowed in this mode. For each selected provider it compares the displayed whole percentages against that provider’s previous result on the same model version. AI must not rise and Human must not fall. At least one external provider must improve on one of those measures. GPTZero reports class probabilities and Pangram reports coverage. Folio never averages them or claims to verify authorship.

Folio ranks alternatives by the number of providers that improve, then DetectorScope score and wording similarity. It rechecks DetectorScope before committing and reuses the winning full-body readings as the baseline for the next change. It protects the edited passage from further automatic changes during that run. Missing external checks, changed versions and provider errors stop the run. Manual single previews retain the original DetectorScope-only rule. The comparison panel shows the last evaluated candidate. History and the exported review include decisions, versions, scores and excerpts, including undone edits. Replacing the draft clears this in-memory history. Handle the export as private writing.

#### Running a batch

After checking a draft, choose **Fix all** in the Review panel. It appears when there is an open highlight with a score that can drop. The run uses the draft’s approved detector, account and suggestion settings. Each passage may use two paid editing requests, up to three candidate checks and a fresh scan of the revised draft. A cached recommendation can be reused for the exact same context.

With DetectorScope alone, Folio starts with the selected open highlight and applies the top verified recommendation, even if you were previewing another option. It keeps a change only if a fresh recheck confirms a lower displayed score in the edited section and no increase in another section. It then rebuilds the queue from that scan. It skips passages without a qualifying suggestion, respects prior **Keep as is** choices and leaves unresolved highlights open for manual review. The run ends when no eligible highlights remain or a service fails. Check the final wording for subtle changes in meaning or voice.

**Stop** keeps changes that finished rechecking. Requests already sent may still use credits. **Undo all** restores the text, scores and decisions from before the run in a single step. The entire run is one undo history entry. If you make later edits, undo those first. **Redo** restores the completed changes without running the batch again.

## Suggestions and privacy

**Suggest AI edits automatically** is preselected when you approve a draft for public checking. Uncheck it for local suggestions only. The saved example is read-only for scoring until you choose **Check for suggestions** to establish a current baseline. You can still edit the example at any time. Local DetectorScope users can opt in separately. In **Analysis mode**, choose **Use local suggestions only** to stop automatic AI requests.

Folio automatically asks for up to three distinct edits for the selected, unresolved passage. Each starts from the same original wording. The model can return fewer if changes would sound forced. For single previews, Folio ranks the verified options by the lowest DetectorScope score at the precision returned by the detector. A tie goes to the version that keeps the most original wording, measured by character sequence similarity. The **Recommended** option is selected first. Choose another score to compare the wording and accept or refine that option without new requests. If only one version qualifies it appears directly. If any check is unavailable, Folio excludes that version and only ranks the results it could verify.

Moving quickly past highlights skips unnecessary requests. Cached previews are bound to the full text, detector mode, model, settings, scores, section boundaries, selected range, editor and observations. The server signs the scan details for this draft without storing its text. Run a fresh check after a server restart. The current launcher uses one API process.

Before releasing a single preview, Folio tests the change on a temporary copy of the full body using the same DetectorScope mode. The whole AI percentage displayed for the draft must fall by at least one point. For multiple sections, the edited section must improve, no other score may rise, and the boundaries must match after accounting for the edit length. If a check fails, the comparison is ambiguous, or the score ties or rises, Folio withholds the wording and leaves the original intact. The comparison is a measurement for that exact text and detector. A lower score cannot establish authorship or guarantee the next result.

**Local edit** restricts proposed changes to a small list of mechanical phrase shortenings that also pass checks on protected details, punctuation, wording overlap and voice. It does not call a remote generative model. When using the public detector, both local and AI preview checks send the temporary draft to the same public service. Each eligible version needs a separate detector check, up to three per passage. These checks can use the signed-in allowance if enabled. Long drafts can require multiple section scans per check. A rejected preview can still consume analysis or model credits. **AI preview** returns to the AI result.

Review the differences and choose **Accept change**, **Refine edit** or **Keep as is**. Custom wording is your own choice. Changing a preview removes its score comparison. After an acceptance, DetectorScope rechecks the updated body and advances to the next surviving open passage in the previous review order, wrapping at the end. Signals already addressed inside the accepted wording count as edited. New signals remain open for review. A failed recheck leaves the edit available to undo and offers a retry that resumes the review.

Folio uses [Qwen3-235B-A22B-Instruct-2507](https://huggingface.co/Qwen/Qwen3-235B-A22B-Instruct-2507) through [Hugging Face Inference Providers](https://huggingface.co/docs/inference-providers/tasks/chat-completion) and DeepInfra. A request sends the selected passage, up to 240 Unicode characters on each side and up to six detector observations. For short documents this may include the entire body. The editor can decline to change a passage. Folio compares names, quotes, numbers, qualifiers, pronouns and wording overlap. A second request compares each remaining version independently with the original in context. Each version needs explicit approval for both meaning and voice. A missing or ambiguous review mapping stops that batch. Models can still miss subtle differences. Review each preview before accepting.

Generation requires a token with inference permission. With the full install, use `hf auth login` on the server or supply `HF_TOKEN` in the process environment. With requirements-web.txt alone, supply `HF_TOKEN`. Credentials stay on the server. Each batch or retry may use up to two [billable requests](https://huggingface.co/docs/inference-providers/pricing), even if a response is discarded. With automatic suggestions enabled, selecting a passage or advancing after a recheck may start a paid preview. Opening Folio alone does not start a paid request. Set `FOLIO_AI_EDITS=0` to disable AI edits. To disable remote model use, also set `FOLIO_PUBLIC_SPACE=0` and leave both external API keys unset.

Optional overrides are FOLIO_REWRITE_MODEL, FOLIO_REWRITE_URL (a full HTTPS or loopback chat/completions endpoint) and FOLIO_REWRITE_KEY. Custom endpoints must support JSON mode. The saved Hugging Face credential is only used for the exact Hugging Face router URL. Server settings come from environment variables. Folio does not import .env automatically.

Folio does not persist drafts or log request bodies. The browser keeps the current draft and undo history in memory. Hosting providers and the remote services you opt into have their own policies. Stopping a scan cannot recall data already transmitted.

## Tests and maintenance

```sh
npm test
npm run test:api
npm run build
```

Tests use synthetic data and the bundled sample. Model tests exercise the published library with a miniature Gemma checkpoint, and protocol tests use mock Gradio responses. For a live check in the UI, use the fictional example and Recheck. To deliberately regenerate only the saved example, run `.venv/bin/python -m scripts.example` and rebuild. That optional script sends the included fictional story to the public Space.

## Credits

Based on Dugan et al., [Building Auditable AI Text Detectors with Sparse Autoencoders](https://arxiv.org/abs/2610.30006v1). [DetectorScope](https://github.com/google-deepmind/detectorscope) software is Apache 2.0. The [heads, feature descriptions and derived SAE materials](https://huggingface.co/liamdugan/detector-scope) are CC BY 4.0. The included sample reformats feature evidence and offsets from the demo. The Gemma extractor is subject to the [Gemma Terms](https://gemma.ai/resources/terms/) and [use policy](https://gemma.ai/resources/prohibited-use/). The source archive contains no model weights.
