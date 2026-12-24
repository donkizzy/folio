# Deploying Folio in the Cloud (No Local GPU Needed)

Folio can run the private 11.8 GB DetectorScope model in the cloud so you and anyone you share it with avoid the public Hugging Face Space rate limits.

Two ready-to-use paths are included:
1. **Modal (Recommended for sharing)** — Permanent HTTPS URL, private NVIDIA L4/T4 GPU, **$30/month free credits**, **$0 when idle** (scales to zero automatically).
2. **Google Colab (Recommended for $0 quick experiments)** — Free T4 GPU notebook with an instant shareable `https://*.trycloudflare.com` link (no credit card or Cloudflare account needed).
3. **CUDA Docker (`Dockerfile.cuda`)** — For RunPod, Vast.ai, Hugging Face GPU Spaces, or any CUDA GPU host.

---

## AI Editing Models: DeepSeek & Qwen

Folio supports **DeepSeek**, **Qwen (Alibaba Cloud Model Studio / DashScope)**, and **Qwen via Hugging Face Router**. Configure one or more keys on the server:

| Provider | Required Env Var | Default Model | Optional Overrides |
| :--- | :--- | :--- | :--- |
| **DeepSeek** | `DEEPSEEK_API_KEY` | `deepseek-chat` | `DEEPSEEK_MODEL`, `DEEPSEEK_URL` |
| **Qwen (DashScope)** | `QWEN_API_KEY` (or `DASHSCOPE_API_KEY`) | `qwen-plus` | `QWEN_MODEL` (e.g. `qwen-max`, `qwen3-235b-a22b`), `QWEN_URL` (use `https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions` for mainland China) |
| **Qwen (Hugging Face)** | `HF_TOKEN` | `Qwen/Qwen3-235B-A22B-Instruct-2507:deepinfra` | `FOLIO_REWRITE_MODEL` |

- Set `FOLIO_REWRITE_PROVIDER` to `deepseek`, `qwen`, `huggingface`, or `auto` (default: `auto`, preferring DeepSeek -> Qwen -> Hugging Face).
- **Live UI switcher:** If you configure **both** DeepSeek and Qwen keys, users can switch between them inside Folio's **Analysis mode** menu.

---

## Protecting Your Shared Link (Recommended)

Folio has no user accounts. Because your server holds your DeepSeek/Qwen API keys and GPU budget, set an optional shared passcode so only people you invite can open the app:

```sh
FOLIO_ACCESS_USER=folio
FOLIO_ACCESS_PASSWORD=your-shared-passcode
```

Browsers will show a standard login prompt once per session. Leave `FOLIO_ACCESS_PASSWORD` unset if you want an open link.

---

## Option 1: Modal (Permanent Shareable Cloud URL — Free up to $30/mo)

Modal's Starter plan includes **$30/month in free compute credits** and scales containers down to zero when nobody is using Folio (~37 hrs/month active on L4, or ~50 hrs/month on T4).

### 1. Build the frontend & install Modal CLI

```sh
npm ci
npm run build
pip install modal
modal setup
```

### 2. Create your Modal secret with your API keys

Include whichever AI providers you want (plus an optional shared password):

```sh
modal secret create folio-secrets \
  DEEPSEEK_API_KEY="sk-..." \
  QWEN_API_KEY="sk-..." \
  FOLIO_REWRITE_PROVIDER="deepseek" \
  FOLIO_ACCESS_USER="folio" \
  FOLIO_ACCESS_PASSWORD="choose-a-passcode"
```

*(If you only have DeepSeek right now, omit `QWEN_API_KEY`—you can update the secret anytime in the Modal dashboard or with `modal secret create --force folio-secrets ...`.)*

### 3. Download the DetectorScope weights once (CPU-only, persistent Volume)

```sh
modal run deploy/modal_app.py::download_model
```

This downloads and SHA-256 verifies the ~11.8 GB weights into the persistent `folio-detectorscope-weights` Modal Volume so future deploys start fast without re-downloading.

### 4. Deploy Folio

```sh
modal deploy deploy/modal_app.py
```

Modal prints your live HTTPS URL (for example, `https://<your-workspace>--folio-web.modal.run`). Share that link with testers!

- **Switch GPU tier:** Default is `L4` (24 GB VRAM, fast `bfloat16`). To use cheaper `T4` (~$0.59/hr active):
  ```sh
  FOLIO_MODAL_GPU=T4 modal deploy deploy/modal_app.py
  ```
- **Idle timeout:** Containers scale to $0 after 5 minutes of inactivity (`FOLIO_MODAL_SCALEDOWN=300`). Adjust if you want faster scale-down (e.g. `120`).
- **First visit after idle:** Cold start takes ~20–40 seconds while the container loads the weights onto the GPU; subsequent scans take only a few seconds.

---

## Option 2: Google Colab ($0 Quick Experiments + Live Shareable Link)

Use the included notebook [`notebooks/folio_colab.ipynb`](notebooks/folio_colab.ipynb):

1. Push your branch to GitHub (or upload `notebooks/folio_colab.ipynb` to Google Colab directly).
2. Open in Colab: `https://colab.research.google.com/github/donkizzy/folio/blob/main/notebooks/folio_colab.ipynb`
3. Select **Runtime -> Change runtime type -> T4 GPU**.
4. *(Recommended)* Add `DEEPSEEK_API_KEY`, `QWEN_API_KEY`, and optionally `FOLIO_ACCESS_PASSWORD` in Colab's **Secrets** sidebar (key icon on the left).
5. Run all 5 cells. Cell 5 prints a public **`https://*.trycloudflare.com`** link you can immediately share with people while the Colab tab stays open.

---

## Option 3: CUDA Docker (RunPod, Vast.ai, HF GPU Space, or GPU VPS)

Build and run `Dockerfile.cuda` on any NVIDIA GPU host:

```sh
docker build -f Dockerfile.cuda -t folio-cuda .
docker run --gpus all -p 7860:7860 \
  -v ~/.cache/huggingface:/home/user/.cache/huggingface \
  -e FOLIO_DOWNLOAD_ON_START=1 \
  -e DEEPSEEK_API_KEY="sk-..." \
  -e QWEN_API_KEY="sk-..." \
  -e FOLIO_ACCESS_PASSWORD="choose-a-passcode" \
  folio-cuda
```

- On **RunPod**, expose HTTP port `7860` and attach a 20 GB+ persistent volume at `/home/user/.cache/huggingface`.
- On **Hugging Face Spaces**, use an Nvidia T4/L4 Space with persistent storage enabled so the weights aren't re-downloaded on every wake-up.
