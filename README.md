# Video Summarizer & AI Persona Suite

This repository contains a powerful, fully local AI ecosystem comprising two distinct but interconnected applications: a **Video Summarizer** and an **AI Persona Generator**. Both applications share a robust local backend architecture, utilizing local LLMs, transcription models, and a shared vector database.

---

## 🏗️ High-Level Architecture

Both applications are completely decoupled at the API and Frontend layers but share a unified PostgreSQL (`pgvector`) database. This shared architecture ensures that heavy compute tasks (transcribing a 3-hour podcast and generating embeddings) are **never duplicated**. If a video is processed by the Summarizer app, its knowledge is instantly available to the AI Persona app, and vice versa.

### Tech Stack
- **Database:** PostgreSQL with `pgvector` (via Docker)
- **Backend(s):** Python (FastAPI, SQLModel) managed by `uv`
- **Frontend(s):** Next.js (TypeScript, App Router) with Vanilla CSS Modules
- **AI Models (All Local):**
  - **LLM / RAG:** `llama3.1:8b` (via Ollama)
  - **Embeddings:** `nomic-embed-text` (via Ollama)
  - **Transcription:** `faster-whisper` (base model)
  - **Voice Cloning / TTS:** `NeuTTS` (neuphonic/neutts-nano via GGUF)
  - **PDF Parsing:** Nutrient `pdf-to-markdown` skill

---

## 📱 The Applications

### 1. Video Summarizer (Port 3000)
A tool to rapidly digest long-form YouTube content (lectures, podcasts). 
- **Features:** 
  - Pasting a YouTube link automatically downloads the audio, extracts official YouTube chapters, and transcribes the content.
  - Generates a highly structured 4-part intelligence report (TL;DR, Takeaways, Technical Breakdown, Action Items).
  - Provides a dedicated RAG (Retrieval-Augmented Generation) chat interface to ask specific questions about the video, complete with exact timestamp citations.

### 2. AI Persona Generator (Port 3001)
A tool to create "Digital Twins" of internet personalities, authors, or lecturers.
- **Features:**
  - **Admin Dashboard:** Create a persona, set their system prompt, and curate their knowledge base.
  - **Multi-Modal Ingestion:** Upload PDF/EPUB books (converted cleanly to Markdown) or paste batch YouTube URLs.
  - **Voice Cloning:** Earmark a specific 3-second timestamp in a YouTube video to automatically extract and transcribe a reference voice sample.
  - **Federated Chat:** Chat with the persona. The RAG system simultaneously queries their books and podcasts, responds in character, and generates an inline audio player speaking the response in their cloned voice via NeuTTS.

---

## 🛠️ Setup & Installation

### Prerequisites
1. **Docker:** Required for the PostgreSQL vector database.
2. **uv:** The extremely fast Python package manager (`curl -LsSf https://astral.sh/uv/install.sh | sh`).
3. **Node.js & npm:** Required for the Next.js frontends.
4. **Ollama:** Installed locally with the following models pulled:
   ```bash
   ollama pull llama3.1:8b
   ollama pull nomic-embed-text
   ```
5. **System Packages:** `ffmpeg` and `yt-dlp` must be installed on your system.

### Initialization
The python dependencies are managed by `uv` and will be auto-resolved when you run the backends. For the frontends, install the Node modules:
```bash
cd summarizer-frontend && npm install
cd ../persona-frontend && npm install
```

---

## 🍎 Specific Instructions for Mac Users

If you are setting this up on a macOS environment (especially Apple Silicon M1/M2/M3), the core architecture remains exactly the same! `uv`, Next.js, and Docker all work natively. However, there are a few specific setup differences:

1. **System Packages via Homebrew**: 
   The easiest way to install the required system libraries on a Mac is using [Homebrew](https://brew.sh/). Once Homebrew is installed, run:
   ```bash
   brew install ffmpeg yt-dlp
   ```
2. **Ollama on Apple Silicon**:
   Ollama is brilliantly optimized for macOS. If you are on an M-series Mac, Ollama will automatically use your Apple Silicon GPU (Metal) to run `llama3.1:8b` and embeddings, resulting in blazing fast speeds without any configuration changes.
3. **Python Hardware Acceleration**:
   Modern Macs do not use NVIDIA GPUs (CUDA). Therefore, the backend python scripts for transcription (`faster-whisper`) and voice cloning (`NeuTTS`) must remain set to `device="cpu"` as they currently are in the codebase. Apple's M-series CPUs are incredibly powerful and handle these `int8` quantized local models quite well!

---

## 🚀 Running the Ecosystem

To run the full suite, you will need multiple terminal tabs. 

### Step 1: Start the Shared Database (Terminal 1)
From the root directory, start the Postgres container:
```bash
docker compose up -d
```
*(This maps to a local Docker volume, so your chat history, transcripts, and vectors will persist across reboots).*

### Step 2: Start the Video Summarizer (Terminals 2 & 3)
**Backend (Port 8000):**
```bash
uv run uvicorn summarizer_backend.main:app --port 8000
```
**Frontend (Port 3000):**
```bash
cd summarizer-frontend && npm run dev
```
Access the Summarizer at **http://localhost:3000**

### Step 3: Start the AI Persona App (Terminals 4 & 5)
**Backend (Port 8001):**
```bash
uv run uvicorn persona_backend.main:app --port 8001
```
**Frontend (Port 3001):**
```bash
cd persona-frontend && npm run dev -- -p 3001
```
Access the Persona App at **http://localhost:3001**

---

## ⚡ Enabling GPU Acceleration (NVIDIA / CUDA)

By default, this repository is configured to run entirely on the **CPU** to ensure maximum compatibility out-of-the-box. However, AI workloads (transcription, TTS generation) rely heavily on matrix multiplications. 

If you have a dedicated NVIDIA GPU, you can drastically reduce processing times (e.g., a 2-minute transcription dropping from minutes to ~3 seconds) by enabling CUDA.

To enable GPU acceleration, update the `device` flags in the python scripts:

**1. Faster-Whisper (Transcription)**
Open `summarizer_backend/pipeline.py` and `persona_backend/ingestion.py`. Find the Whisper initialization:
```python
# Change this:
model = WhisperModel("base", device="cpu", compute_type="int8")

# To this:
model = WhisperModel("base", device="cuda", compute_type="float16") # or int8_float16
```

**2. NeuTTS (Voice Cloning)**
Open `persona_backend/main.py`. Find the NeuTTS initialization in the `lifespan` function:
```python
# Change this:
tts_engine = NeuTTS(
    backbone_repo="neuphonic/neutts-nano", 
    backbone_device="cpu",
    codec_repo="neuphonic/neucodec",
    codec_device="cpu"
)

# To this:
tts_engine = NeuTTS(
    backbone_repo="neuphonic/neutts-nano", 
    backbone_device="cuda",
    codec_repo="neuphonic/neucodec",
    codec_device="cuda"
)
```
*(Note: Ollama automatically detects and utilizes your GPU for LLM inference and embeddings, so no changes are needed there).*

---

## 🔮 Future Roadmap: Hybrid Cloud/Local Integration

While local LLMs are fantastic for privacy and free, rapid RAG queries, their context windows are often too small to summarize massive 3+ hour podcasts effectively. 

In a future update, the plan is to implement a **Bring Your Own Key (BYOK)** feature for proprietary models (like Anthropic's Claude 3.5 Sonnet or OpenAI's GPT-4o).
- **The Workflow**: Users will be able to paste their own API key into a frontend Settings page (or add it to a local `.env` file).
- **Hybrid Routing**: The backend will use the proprietary Cloud API for the initial, massive whole-document summarization step (taking advantage of their 100k+ token context windows). However, the app will continue to use the local Ollama models and local PostgreSQL vector database for all subsequent RAG chats, ensuring the day-to-day use of the personas remains entirely free and private.
