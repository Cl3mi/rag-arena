# rag-arena eval collector

A single, self-contained container that scores **your** RAG system on a shared
set of website questions using the same retrieval metrics as the operator's
reference system. It needs **no GPU, no model download, and no database of its
own**. You run it locally, POST each answered question to it, then export one
`report.json` and send it back. The operator runs the LLM-as-judge over both
reports and produces the side-by-side comparison.

The container exposes three HTTP endpoints under `/api/external/*`. There is no
UI, no shell, and no access to the operator's source code, prompts, or
pipelines.

---

## 1. Prerequisites

- Docker 24+ and `docker compose`
- A `read:packages` PAT for `ghcr.io` — see [`LICENSE`](./LICENSE)

No GPU, no Ollama, no Postgres. The image is a few hundred MB.

---

## 2. Start

```bash
# Authenticate against GHCR using the credentials in LICENSE
echo "$GHCR_PAT" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin

cp .env.example .env
# → edit .env:
#   EVAL_API_KEY   a long random string
#   SYSTEM_LABEL   the name your results appear under in the comparison
#   EVAL_IMAGE_TAG the exact collector version the operator tells you to run —
#                  both sides must use the same tag or the comparison is invalid

docker compose up -d
```

The collector listens on `127.0.0.1:3000`. Opening it in a browser returns a
small JSON health response. Verify the question set loaded:

```bash
curl -H "Authorization: Bearer $EVAL_API_KEY" \
     http://127.0.0.1:3000/api/external/queries | jq '.queries | length'
```

---

## 3. The three endpoints

All require `Authorization: Bearer $EVAL_API_KEY`.

### `GET /api/external/queries`

Returns the shared question set with the ground-truth URLs. **Ingest the same
source URLs into your own system before evaluating** — retrieval is compared by
document URL, so a system that never ingested a page cannot retrieve it.

```json
{
  "questionSetVersion": "v1",
  "queries": [
    { "id": "q1", "query": "…", "category": "…", "difficulty": "easy",
      "expectedUrls": ["https://…"] }
  ]
}
```

### `POST /api/external/run`

Call once per answered question, at answer-generation time.

```json
{
  "sessionId":     "run-2026-07-23",
  "systemLabel":   "partner-org",
  "queryId":       "q1",
  "answer":        "<your model's answer>",
  "context":       "<the context your retriever passed to the LLM>",
  "retrievedUrls": ["https://…", "…"],
  "latency":       { "retrievalMs": 120, "generationMs": 800 }
}
```

The container resolves the ground-truth URLs **itself**, by `queryId`, from the
set baked into the image — they are not read from your request. It computes
Recall@5/10, MRR, nDCG, Hit@1/5/10, records the latency, and returns the
metrics. URLs are normalised (lowercased, trailing slash stripped) before
matching, so trivial formatting differences are fine.

Re-posting the same `queryId` within a `sessionId` **overwrites** the earlier
attempt, so a run that failed halfway can simply be re-run.

`systemLabel` may be omitted — it then falls back to the `SYSTEM_LABEL`
environment variable from your `.env`.

### `GET /api/external/report?sessionId=…`

Downloads the full `report.json`: every row plus an aggregate summary including
latency mean/median/p95/p99. Send this file to the operator.

```jsonc
{
  "systemLabel": "partner-org",
  "sessionId": "run-2026-07-23",
  "questionSetVersion": "v1",
  "generatedAt": "2026-07-23T10:00:00.000Z",
  "rows": [{ "queryId": "q1", "query": "…", "answer": "…", "context": "…",
             "expectedUrls": [], "retrievedUrls": [],
             "retrieval": { "recallAt5": 1, "…": 1 },
             "latency": { "retrievalMs": 120, "generationMs": 800, "totalMs": 920 } }],
  "summary": { "total": 20, "retrieval": {}, "latency": {} }
}
```

Omit `sessionId` and the endpoint returns 400 plus the list of sessions it holds.

---

## 4. Minimal Python integration

This is the only client code you have to write.

```python
# eval_client.py
import os, time, requests

BASE    = os.environ.get("EVAL_BASE", "http://127.0.0.1:3000")
KEY     = os.environ["EVAL_API_KEY"]
HDR     = {"Authorization": f"Bearer {KEY}"}
SESSION = os.environ.get("EVAL_SESSION", "run-1")
LABEL   = os.environ.get("SYSTEM_LABEL", "partner-org")

def queries():
    r = requests.get(f"{BASE}/api/external/queries", headers=HDR, timeout=30)
    r.raise_for_status()
    return r.json()["queries"]

def submit(q, answer, context, retrieved_urls, retrieval_ms, generation_ms):
    r = requests.post(f"{BASE}/api/external/run", headers=HDR, json={
        "sessionId": SESSION, "systemLabel": LABEL, "queryId": q["id"],
        "answer": answer, "context": context, "retrievedUrls": retrieved_urls,
        "latency": {"retrievalMs": retrieval_ms, "generationMs": generation_ms},
    }, timeout=60)
    r.raise_for_status()
    return r.json()
```

Wire it into your existing run loop:

```python
from eval_client import queries, submit

for q in queries():
    t0 = time.time()
    hits = my_retriever(q["query"], top_k=10)          # <— your code
    t1 = time.time()
    ctx = "\n\n".join(h["text"] for h in hits)
    answer = my_generator(q["query"], ctx)             # <— your code
    t2 = time.time()

    submit(q, answer, ctx, [h["url"] for h in hits],
           int((t1 - t0) * 1000), int((t2 - t1) * 1000))
```

---

## 5. Sending the report back

```bash
curl -H "Authorization: Bearer $EVAL_API_KEY" \
     "http://127.0.0.1:3000/api/external/report?sessionId=$EVAL_SESSION" \
     -o report.json
```

Send `report.json` to the operator (email, SFTP, signed S3 URL — whatever was
agreed). The operator judges both reports with one judge model on one machine,
so the two systems are scored under identical conditions.

Note that the report contains the **answers and retrieved context your system
produced**. Review it before sending if that is sensitive.

---

## 6. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `401 Unauthorized` | Wrong / missing bearer token | Re-export `EVAL_API_KEY`; it must match `.env` |
| `400 unknown queryId` | `queryId` not from `/queries` | Send the `id` exactly as returned by `GET /queries` |
| All Recall@K = 0 | Your system never ingested the ground-truth URLs, or returns different canonical URLs | Ingest the same source URLs; compare your `retrievedUrls` against `expectedUrls` from `/queries` |
| `400 sessionId query param required` | `/report` called without a session | Pass `?sessionId=…`; the error body lists the sessions on disk |

---

## 7. Tear-down

```bash
docker compose down -v   # stops the container AND deletes the SQLite scratch data
```
