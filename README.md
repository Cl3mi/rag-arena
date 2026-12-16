<div align="center">

# rag-arena

**Three ways to build RAG over a website. One lab to find out which one actually works.**

Crawl a site, index it with three different retrieval strategies, chat with it, and measure
retrieval quality and answer quality side by side. Hallucinations and retrieval misses are
classified, not guessed at.

[![SvelteKit](https://img.shields.io/badge/Svelte-5-FF3E00?logo=svelte&logoColor=white)](https://svelte.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-pgvector-4169E1?logo=postgresql&logoColor=white)](https://github.com/pgvector/pgvector)
[![Bun](https://img.shields.io/badge/runtime-Bun-000000?logo=bun&logoColor=white)](https://bun.sh)
[![Docker](https://img.shields.io/badge/docker%20compose-ready-2496ED?logo=docker&logoColor=white)](#-quick-start)
[![CI](https://github.com/Cl3mi/rag-arena/actions/workflows/ci.yml/badge.svg)](https://github.com/Cl3mi/rag-arena/actions/workflows/ci.yml)
[![LLM](https://img.shields.io/badge/LLM-Ollama%20·%20OpenAI%20·%20OpenRouter-8957e5)](#-configuration)

<img src="docs/images/screenshot-dashboard.png" alt="rag-arena dashboard showing indexed documents, chunks, facts and pipeline metrics" width="900">

</div>

---

## Why this exists

"Add RAG to the website" hides a lot of decisions: how to chunk, what to embed, how to retrieve,
and how to tell a retrieval miss from a model that made things up. Most projects pick one answer
and hope.

rag-arena implements **three complete pipelines over the same corpus**. It then gives you the
tooling to compare them on the same questions, under the same judge, with failures attributed to
their cause.

| | **Chunk** | **Fact** | **LLM** |
|---|---|---|---|
| **Indexes** | 512-token chunks (128 overlap) | Atomic sentences, typed `SPEC` `PROC` `DEF` `REL` | LLM-written summary of each chunk |
| **Embeds** | Raw chunk text | The sentence itself (sparse side uses ±1 sentence of context) | The summary |
| **Retrieves** | Hybrid BM25 + dense (α = 0.7) | Dense / hybrid, grouped back to documents | Dense |
| **Good at** | General-purpose baseline | Precise specs, prices, dates, lists | Paraphrased, conceptual questions |

<div align="center">
<img src="docs/images/architecture.svg" alt="Architecture: ingestion feeds three pipelines stored in PostgreSQL with pgvector, consumed by chat, evaluation and the judge" width="900">
</div>

## ✨ What you can do with it

- 🌐 **Crawl any site.** Scrape single URLs or import a sitemap. Pages go through Mozilla Readability and Turndown into clean Markdown. The raw HTML is stored, so **re-indexing never re-fetches**.
- 🔀 **Run three pipelines in parallel.** One ingestion pass populates all three indexes. Re-index any subset with `POST /api/reindex`.
- 💬 **Chat with your knowledge base** through any pipeline, with an optional cross-encoder reranker (`bge-reranker-base`).
- 📏 **Measure retrieval.** Recall@K, MRR, nDCG, Hit@K, result diversity, overlap between pipelines, and latency, per pipeline and per run, with run-over-run comparison.
- ⚖️ **Judge answers.** An LLM judge scores groundedness, completeness and correctness (1-5), flags hallucination, and decides whether the question was answerable from the retrieved context. Each row gets a majority vote over 3 calls.
- 🩺 **Diagnose failures.** Every answer is classified as `normal`, `retrieval_failure`, `generation_failure`, `hallucination_failure` or `robust_generation`, so you know whether to fix retrieval or generation.
- 🤝 **Benchmark someone else's RAG.** Ship a small, judge-free collector container to a partner, take their `report.json`, and score both systems under one judge in one pass.
- 🧩 **Embed it.** The chat ships as a `<chat-widget>` web component you can drop into any page, configurable in the UI.
- 👍 **Learn from feedback.** Conversations are persisted with thumbs up/down, reviewable in the UI, and exportable as a preference dataset for LoRA fine-tuning.

## 📸 Tour

<table>
<tr>
<td width="50%"><b>Evaluate.</b> Pipelines side by side<br><img src="docs/images/screenshot-evaluate.png" alt="Evaluation page comparing chunk, fact and LLM pipelines on Recall, MRR, Hit@K and latency"></td>
<td width="50%"><b>Quality.</b> Judge scores and failure diagnosis<br><img src="docs/images/screenshot-quality.png" alt="Answer quality page with groundedness, correctness, completeness and failure-type breakdown"></td>
</tr>
<tr>
<td width="50%"><b>Knowledge base.</b> Browse documents with their chunks, facts and summaries<br><img src="docs/images/screenshot-knowledge.png" alt="Knowledge base page listing indexed documents with chunk, fact and LLM-summary counts"></td>
<td width="50%"><b>Dashboard.</b> Corpus size and latest results at a glance<br><img src="docs/images/screenshot-dashboard.png" alt="Dashboard with document, chunk, fact and domain counters"></td>
</tr>
</table>

<sub>Screenshots show a demo corpus (a public company website) and a sample evaluation run. Your numbers will differ.</sub>

## 🔬 How evaluation works

<div align="center">
<img src="docs/images/evaluation-flow.svg" alt="Two-phase evaluation: retrieval metrics, then LLM-as-judge, then failure classification" width="900">
</div>

Retrieval metrics alone cannot tell you why an answer was bad, and judge scores alone cannot
tell you whether the right page was ever found. The lab combines both signals, and handles the
awkward cases explicitly:

- **Unanswerable rows are zeroed and excluded from judge means**, so a correct "I don't know" never inflates the averages.
- **A refusal on a retrieval miss is a retrieval failure**, not a high-scoring answer.
- **Judge context is capped separately from generation context** (24,000 vs 8,000 chars), so a partner system that packs more into its prompt is judged on what its model actually saw.
- **Ollama's context window is set explicitly** for judge calls. The default would silently truncate long prompts.

## 🤝 Partner comparison

Want to know how your RAG stacks up against another team's, without sharing code or models?

```
  you                                   partner
  ┌───────────────┐                     ┌───────────────┐
  │ collector     │                     │ collector     │
  │ (same image)  │                     │ (same image)  │
  └──────┬────────┘                     └──────┬────────┘
         │ report.json                         │ report.json
         └───────────────┐       ┌─────────────┘
                         ▼       ▼
                   /compare  (one judge, one pass)
```

The collector (`eval-dist/`) is a single container with no GPU, no Postgres and no Ollama. It
exposes the shared question set, computes retrieval metrics **server-side from the question ID**
so ground truth cannot be redefined, and stores rows in SQLite. Both sides run the same pinned
image tag. `/compare` then judges both reports identically, warns on question-set or coverage
mismatches, recomputes aggregates from the rows instead of trusting uploaded summaries, and
persists the result so re-viewing never re-judges. See [`eval-dist/README.md`](eval-dist/README.md).

## 🚀 Quick start

**Prerequisites:** [Bun](https://bun.sh), Docker with Compose, and either Ollama (local) or an
OpenAI / OpenRouter key.

```bash
git clone https://github.com/Cl3mi/rag-arena.git
cd rag-arena
bun install
cp .env.example .env          # defaults work for local Ollama

docker compose up -d          # PostgreSQL + pgvector
bun run dev                   # http://localhost:5173
```

Tables and the `vector` extension are created on first start. The first request loads BGE-M3
locally, so expect a one-time model download.

Then: **Crawl** a site → **Chat** with it → add test queries → **Evaluate** → **Quality**.

### Docker profiles

```bash
docker compose up                                 # Postgres only (remote LLM / embeddings)
docker compose --profile web up                   # + frontend container on :3030
docker compose --profile ollama up                # + Ollama (CPU)
docker compose --profile gpu up                   # + Ollama (NVIDIA GPU)
docker compose --profile web --profile ollama up  # fully self-contained, no remote API
```

## ⚙️ Configuration

Everything lives in `.env` (see [`.env.example`](.env.example)). Restart the dev server after
changing it.

| Variable | Purpose | Default |
|---|---|---|
| `LLM_PROVIDER` | Generation and judge backend: `ollama`, `openai` or `openrouter` | `ollama` |
| `OLLAMA_MODEL` / `OLLAMA_JUDGE_MODEL` | Local generation / judge models | `llama3.2` / `qwen2.5:7b` |
| `EMBEDDING_PROVIDER` | `local` (BGE-M3) or `openai` | `local` |
| `EMBEDDING_DIMENSION` | Must match the embedding model | `1024` |
| `DATABASE_*` | PostgreSQL connection | local compose DB |
| `BODY_SIZE_LIMIT` | Raise in production so `/api/compare` can receive two reports | 50 MB in compose |

The default judge (`qwen2.5:7b`) fits on a 6 GB GPU.

## 🧱 Tech stack

| Layer | Choice |
|---|---|
| App | SvelteKit 2 + Svelte 5, `adapter-node` |
| Language | TypeScript |
| Storage | PostgreSQL 16 + pgvector, Drizzle ORM; SQLite for the partner collector |
| Embeddings | BGE-M3 (1024-d dense + sparse) via `@xenova/transformers`, run locally |
| Reranking | `bge-reranker-base` cross-encoder |
| Extraction | Mozilla Readability, Turndown, `natural` sentence tokenizer |
| LLM | Ollama, OpenAI or OpenRouter behind one client |
| Tooling | Bun, Vitest, Chart.js |

## 🗂️ Project layout

```
src/
├── routes/                  # UI pages and /api/* endpoints
│   ├── crawl/ knowledge/ evaluate/ quality/ compare/ conversations/ settings/
│   └── api/                 # scrape, sitemap, query, chat, evaluate, judge, compare, reindex, external/*
└── lib/server/
    ├── pipeline/            # traditional/ · facts/ · llm/ · shared/ingest.ts
    ├── embeddings/          # BGE-M3 singleton
    ├── evaluation/          # metrics, judge, failure classification, preferences
    ├── compare/ collector/  # partner comparison
    ├── llm/                 # provider-agnostic client
    └── db/                  # Drizzle schema and initialisation
eval-dist/                   # shippable collector container
static/widget/               # embeddable <chat-widget> bundle
```

## 🧪 Development

```bash
bun run dev          # dev server on :5173
bun run check        # TypeScript + Svelte type checking
bun run test         # Vitest (collector, scoring, comparison, classification)
bun run build        # production build
bun run build:widget # rebuild the embeddable widget
```

### Embedding the chat widget

```html
<script src="https://your-server.com/widget/chat-widget.iife.js"></script>
<chat-widget api-url="https://your-server.com" title="Assistant"></chat-widget>
```

Colours, title, badge and suggested questions are configured on the **Widget** page.

### ⚠️ Database migrations

Do not run `bun run db:push` against an existing database without reading every prompt. Schema
drift can make it propose destructive changes, including altering vector columns (which discards
stored embeddings). Prefer explicit `CREATE TABLE` SQL for new tables. Details are in
[`CLAUDE.md`](CLAUDE.md).

## 📚 More documentation

- [`CLAUDE.md`](CLAUDE.md): architecture notes, tuning decisions and caveats
- [`eval-dist/README.md`](eval-dist/README.md): running the partner collector
- [`docs/`](docs): design specs and implementation plans

## 📄 License

No open-source license has been applied to this repository yet, so all rights are reserved by
default. The collector image in `eval-dist/` ships under its own evaluation license.
