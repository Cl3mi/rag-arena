# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Development
bun run dev          # Start dev server (port 5173)
bun run build        # Production build
bun run preview      # Preview production build
bun run check        # TypeScript + Svelte type checking
bun run check:watch  # Type checking in watch mode
bun run test         # Vitest unit tests (pure collector/compare logic)

# Database (Drizzle ORM)
bun run db:push      # ⚠️ DANGEROUS on an existing DB — read the warning below
bun run db:generate  # Generate migration files from schema changes
bun run db:studio    # Open Drizzle Studio in browser

# Infrastructure
docker compose up                                 # Postgres only (remote LLM/embeddings)
docker compose --profile web up                   # + frontend container on :5173
docker compose --profile ollama up                # + Ollama (CPU)
docker compose --profile gpu up                   # + Ollama (NVIDIA GPU)
docker compose --profile web --profile ollama up  # Everything self-contained (no remote API)
```

Frontend Dockerfile builds with Bun, runs SvelteKit `adapter-node` output on Node 20.
The `web` service inherits `.env` and overrides `DATABASE_HOST=postgres` /
`OLLAMA_URL=http://ollama:11434` so it works inside the compose network.

### Environment variables (`.env`)
```
DATABASE_HOST / DATABASE_PORT / DATABASE_NAME / DATABASE_USER / DATABASE_PASSWORD
OLLAMA_URL          # default: http://localhost:11434
OLLAMA_MODEL        # generation model, default: llama3.2
OLLAMA_JUDGE_MODEL  # judge model, default: qwen2.5:7b
```
Restart the dev server after changing `.env`.

## Architecture

This is a **SvelteKit** research app that compares three RAG pipeline strategies for web document retrieval. It uses **Drizzle ORM** with **PostgreSQL + pgvector** for storage, **BGE-M3** (`@xenova/transformers`) for local embeddings, and **Ollama** for LLM generation and judging.

### Three RAG Pipelines

All three pipelines ingest from the same `documents` table but store to separate tables and use different retrieval strategies:

| Pipeline | Storage table | Retrieval strategy | Embedding target |
|---|---|---|---|
| **chunk** | `traditional_chunks` | Hybrid BM25 + dense (`alpha=0.7`) | Raw text chunk |
| **fact** | `facts_chunks` | Pure dense (hybrid in evaluate) | Atomic sentence (content) |
| **llm** | `llm_chunks` | Pure dense | LLM-generated summary |

**Ingestion flow** (`shared/ingest.ts`): URL → fetch → extract (Mozilla Readability + Turndown markdown) → hash → upsert document → run all 3 pipelines in parallel (LLM pipeline skipped if Ollama unavailable).

**Reindexing** (`POST /api/reindex`): Re-processes stored `raw_html` without re-fetching. Accepts `{ pipelines: ["chunk", "fact", "llm"] }` body to reindex selectively.

### Fact Pipeline specifics (`pipeline/facts/`)

- **extractor.ts**: Uses `natural` sentence tokenizer with custom German/academic abbreviation list. Pre-processes checkmark/bullet chars and date ranges before tokenization. Extracts facts into categories (SPEC, PROC, DEF, REL, OTHER) with confidence scores. `minConfidence: 0.3` is used in ingestion — below this, facts are dropped.
- **embedder.ts**: Dense embedding uses `fact.content` (atomic sentence); sparse embedding uses `sourceContext` (±1 surrounding sentence). Do NOT swap these — using sourceContext for dense drops MRR significantly.
- **retriever.ts**: `searchFacts()` does hybrid BM25+dense search (same as chunk pipeline).

### Embeddings (`embeddings/bge-m3.ts`)

Singleton lazy-loaded `Xenova/bge-m3` model (1024d dense + BM25-style sparse). First request triggers model load; subsequent requests reuse it. `embed()` returns `{ dense, sparse, tokenCount }`.

### Evaluation system

**Two-phase evaluation:**

1. **Retrieval metrics** (`POST /api/evaluate`): Runs all 3 pipelines against `test_queries`, calculates IR metrics (Recall@K, MRR, nDCG, Hit@K), stores to `evaluation_runs` + `evaluation_results` + `rag_runs_evaluation`.

2. **LLM-as-judge** (`POST /api/judge`): Calls `qwen2.5:7b` 3× per row (majority vote), scores groundedness/completeness/correctness (1–5) + hallucination (bool) + answerableFromContext (bool). Classifies each result into one of: `normal`, `generation_failure`, `retrieval_failure`, `robust_generation`, `hallucination_failure`.

**`classifyFailureType()` priority order** (in `judge.ts`):
1. `answerableFromContext=false` + `hallucination=true` + good recall → `hallucination_failure`
2. `answerableFromContext=false` → `retrieval_failure` (regardless of recallAtK)
3. `hallucination=true` + good recall → `hallucination_failure`
4. good recall + good judge mean → `normal`
5. good recall + bad judge mean → `generation_failure`
6. bad recall + bad judge mean → `retrieval_failure`
7. bad recall + good judge mean → `robust_generation`

**`repairFailureTypes()`** fixes NULL and known-wrong classifications in `rag_judge_results` — it does NOT reclassify old `retrieval_failure` rows.

Unanswerable rows (where judge says context lacks the answer) have all scores stored as 0 to prevent inflation of averages. `NULLIF(..., 0)` in quality queries excludes these rows.

### Partner comparison (collector + `/compare`)

Compares this system against a third party's RAG on the same questions. Two
artifacts:

**1. Collector container (`eval-dist/`)** — shipped to the partner *and* run by
us. Judge-free, Postgres-free, Ollama-free: a single container gated to
`/api/external/*` by `EVAL_SERVER_MODE=1` (`src/hooks.server.ts`). Stores rows in
SQLite (`better-sqlite3`, `src/lib/server/collector/store.ts`), keyed on
`(sessionId, queryId)` so re-running a query overwrites rather than
double-counts.

| Endpoint | Purpose |
|---|---|
| `GET /api/external/queries` | Shared question set + ground-truth URLs, with `questionSetVersion` |
| `POST /api/external/run` | `{sessionId, systemLabel, queryId, answer, context, retrievedUrls, latency}` → looks up expected URLs **server-side** by `queryId`, computes retrieval metrics, stores the row |
| `GET /api/external/report?sessionId=…` | Emits `report.json` (rows + summary incl. latency p95). No judge fields. |

The question set lives in `eval-dist/seed/questions.json`, baked into the image
(not bind-mounted) so neither party can redefine the ground truth. Regenerate it
from `test_queries` with `bun run eval-dist/scripts/export-questions.ts`
(`QUESTION_SET_VERSION` bumps the version) and rebuild the image.

**2. `/compare` (main app)** — upload both `report.json` files. `POST /api/compare`
runs `judgeAnswer` + `classifyFailureType` over every row of both reports with
one judge model in one pass, so the two systems are scored under identical
conditions. Unanswerable rows are zeroed and excluded from judge means, matching
`/quality`. Warns on `questionSetVersion` mismatch and on coverage mismatch (a
query only one system answered). Retrieval aggregates are recomputed from the
rows, not trusted from the uploaded `summary`. Persisted in `comparison_runs`
(one jsonb payload per comparison) so re-viewing does not re-judge.

Note `LLM_PROVIDER` (`ollama | openai | openrouter`) selects the judge backend —
the compare pass uses whichever is configured.

**`BODY_SIZE_LIMIT` must be raised in production.** `/api/compare` receives both
reports in one POST; adapter-node's 512 KB default rejects that at roughly 30
questions (20 questions × 8000-char contexts is already ~343 KB). The compose
`web` service sets 50 MB. Over the limit the endpoint returns 413 with an
explicit message — it is not a validation error.

Both parties must run the **same pinned collector image tag** (`EVAL_IMAGE_TAG`);
`:latest` would let them be scored by different builds.

### Key configuration constants

- `EMBEDDING_DIMENSION = 1024` — BGE-M3 output size
- `VECTOR_SEARCH_DEFAULTS.hybridAlpha = 0.7` — dense weight in hybrid search
- `VECTOR_SEARCH_DEFAULTS.similarityThreshold = 0.1` — minimum score filter
- `CHUNKING_CONFIG.maxTokens = 512`, `overlap = 128`
- `JUDGE_CONTEXT_LENGTH = 24000` — judge-side context cap. **No longer tied to
  `MAX_CONTEXT_LENGTH` in the evaluate server (still 8000).** They were kept in
  lockstep while only our own pipelines were judged; the partner comparison
  judges a partner system that packs up to 22000 chars into its prompt, so judging
  at 8000 would score it on a third of what its model saw. Must stay `>=` the
  largest context any compared system emits. Raising it does not change scores
  for locally-generated rows, whose context is already capped at 8000.
- `JUDGE_NUM_CTX = 32768` — Ollama context window for judge calls. Required:
  Ollama's default is far below a 24000-char prompt and would silently truncate
  it. Verified to fit on a 6GB GTX 1660 Super.
- `RECALL_THRESHOLD = 0.5`, `JUDGE_MEAN_THRESHOLD = 3.0` — classification thresholds

### Database schema highlights

- `documents`: source documents with `raw_html` stored for reindexing without re-fetching
- `traditional_chunks`: dense + sparse vectors; `content_markdown` used in generation
- `facts_chunks`: `content` = atomic sentence (embedded dense), `source_context` = ±1 surrounding sentence (embedded sparse); `factIndex` needed for downstream sorting
- `rag_runs_evaluation`: generation log per pipeline per query; `recall_at_k` may be NULL and is backfilled by the judge
- `rag_judge_results`: judge scores; `answerable_from_context` stored so `repairFailureTypes()` can re-classify without re-calling the LLM

### ⚠️ `db:push` is unsafe against the current database

Two independent schema drifts make `drizzle-kit push` propose destructive
statements. Prefer creating new tables with direct `CREATE TABLE` SQL matching
the Drizzle definition, and read every prompt if you do run push.

1. **Vector dimensions.** All three chunk tables are `vector(1536)` in the live
   DB, but `EMBEDDING_DIMENSION` is `1024` (BGE-M3). Push therefore wants to
   `ALTER` those columns, which destroys the stored embeddings. The existing
   corpus (105 documents / 329 + 3954 + 330 chunks) predates the switch to
   BGE-M3 and is **already unusable by the current code** — a dense search
   would fail on dimension mismatch — so a full re-index is needed regardless.
2. **`llm_chunks` was invisible to Drizzle.** It is CREATEd by raw SQL in
   `initializeDatabase()` and, until it was declared in `schema.ts`, push could
   not see it and offered to **DROP** it. It is now declared purely so push
   stops proposing that; `client.ts` remains the source of truth for its DDL.
   Keep the two in sync.

Note that push also creates `vector` columns as `text`, which is why
`ensureVectorColumn()` exists.

### Dynamic SQL caveat

Drizzle ORM dynamic fragment interpolation in WHERE clauses returns 0 rows despite valid data. Use `sql.unsafe(query, params)` with explicit `$1`-style parameter arrays for filtered queries (see `getJudgeDetails()` in `judge.ts`).

### UI routes

| Route | Purpose |
|---|---|
| `/` | Chat interface — query with any pipeline |
| `/crawl` | Scrape URLs / import sitemaps |
| `/evaluate` | Run retrieval evaluations, view metrics |
| `/quality` | LLM judge results, failure breakdown |
| `/compare` | Upload two collector reports, judge both, side-by-side comparison |
| `/knowledge` | Browse ingested documents |
