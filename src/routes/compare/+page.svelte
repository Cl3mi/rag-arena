<script lang="ts">
  import type { PageData } from './$types';
  import type { ComparisonPayload, CoverageManifest } from '$lib/types/compare';

  let { data }: { data: PageData } = $props();

  type Result = ComparisonPayload & { id: string };

  let fileA = $state<File | null>(null);
  let fileB = $state<File | null>(null);
  let coverageA = $state<CoverageManifest | null>(null);
  let coverageB = $state<CoverageManifest | null>(null);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let result = $state<Result | null>(null);
  let showRows = $state(false);

  const FAILURE_TYPES = [
    { key: 'normal', label: 'Normal', cls: 'normal' },
    { key: 'generation_failure', label: 'Generation failure', cls: 'gen-fail' },
    { key: 'retrieval_failure', label: 'Retrieval failure', cls: 'ret-fail' },
    { key: 'robust_generation', label: 'Robust generation', cls: 'robust' },
    { key: 'hallucination_failure', label: 'Hallucination failure', cls: 'halluc' },
    { key: 'not_ingested', label: 'Not ingested', cls: 'not-ingested' },
    { key: 'unclassified', label: 'Unclassified', cls: 'unclassified' },
  ];

  const labelA = $derived(result?.aggregates.a.systemLabel ?? 'A');
  const labelB = $derived(result?.aggregates.b.systemLabel ?? 'B');

  // Lower is better for hallucination rate, higher for answerable rate — so
  // these two can't ride the generic {#each} loops above.
  const hallucinationWin = $derived(
    result
      ? better(result.aggregates.a.hallucinationRate, result.aggregates.b.hallucinationRate, false)
      : null
  );
  const answerableWin = $derived(
    result ? better(result.aggregates.a.answerableRate, result.aggregates.b.answerableRate) : null
  );

  function fmt(n: number | null | undefined, digits = 3): string {
    return n == null ? '—' : n.toFixed(digits);
  }

  /** 'a' | 'b' | null — which side wins, for the ▲ marker. */
  function better(
    a: number | null | undefined,
    b: number | null | undefined,
    higherIsBetter = true
  ): 'a' | 'b' | null {
    if (a == null || b == null || a === b) return null;
    const aWins = higherIsBetter ? a > b : a < b;
    return aWins ? 'a' : 'b';
  }

  async function loadCoverage(event: Event, side: 'a' | 'b') {
    const file = (event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as CoverageManifest;
      if (side === 'a') coverageA = parsed;
      else coverageB = parsed;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  async function run() {
    error = null;
    if (!fileA || !fileB) {
      error = 'Select both report files.';
      return;
    }
    loading = true;
    result = null;
    try {
      const [reportA, reportB] = await Promise.all([
        fileA.text().then(JSON.parse),
        fileB.text().then(JSON.parse),
      ]);
      const res = await fetch('/api/compare', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reportA, reportB, coverageA, coverageB }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error ?? `Compare failed (${res.status})`);
      result = payload as Result;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }
</script>

<div class="compare-page">
  <div class="page-header">
    <h1>Compare RAG systems</h1>
    <p class="subtitle">
      Upload the <code>report.json</code> each collector produced. Both are judged here, by the
      same model in the same pass, so the two systems are scored under identical conditions.
    </p>
  </div>

  <div class="card">
    <h2>Reports</h2>
    <div class="upload">
      <label>
        <span>Report A</span>
        <input
          type="file"
          accept="application/json,.json"
          onchange={(e) => (fileA = e.currentTarget.files?.[0] ?? null)}
        />
      </label>
      <label>
        <span>Report B</span>
        <input
          type="file"
          accept="application/json,.json"
          onchange={(e) => (fileB = e.currentTarget.files?.[0] ?? null)}
        />
      </label>
      <label>
        <span>Coverage A (optional)</span>
        <input
          type="file"
          accept="application/json,.json"
          onchange={(e) => loadCoverage(e, 'a')}
        />
      </label>
      <label>
        <span>Coverage B (optional)</span>
        <input
          type="file"
          accept="application/json,.json"
          onchange={(e) => loadCoverage(e, 'b')}
        />
      </label>
      <button onclick={run} disabled={loading}>
        {loading ? 'Judging…' : 'Compare'}
      </button>
    </div>
    {#if loading}
      <p class="section-desc">
        Running the judge 3× per answer on both reports. This takes a while on CPU.
      </p>
    {/if}
    {#if error}<p class="error">{error}</p>{/if}
  </div>

  {#if result}
    {#if result.versionMismatch}
      <p class="warn">
        ⚠ Question-set versions differ ({result.reportA.questionSetVersion} vs
        {result.reportB.questionSetVersion}). These systems were not scored on the same
        questions — the comparison is not valid.
      </p>
    {/if}
    {#if result.coverageMismatch.onlyInA.length || result.coverageMismatch.onlyInB.length}
      <p class="warn">
        ⚠ Question coverage differs: {result.coverageMismatch.onlyInA.length} quer{result
          .coverageMismatch.onlyInA.length === 1
          ? 'y'
          : 'ies'} answered only by {labelA},
        {result.coverageMismatch.onlyInB.length} only by {labelB}. Averages cover different
        question sets.
      </p>
    {/if}

    {#if result.coverage}
      {@const cov = result.coverage}
      <div class="card">
        <h2>Ingestion coverage</h2>
        <p class="section-desc">
          Each system crawls with its own scraper, so the indexes differ. Questions whose
          ground-truth page is missing from a system's index are classified
          <code>not_ingested</code> rather than counted as a retrieval failure.
        </p>
        <table>
          <tbody>
            <tr><th>Pages in both</th><td>{cov.inBoth}</td></tr>
            <tr><th>Only in {labelA}</th><td>{cov.onlyInA.length}</td></tr>
            <tr><th>Only in {labelB}</th><td>{cov.onlyInB.length}</td></tr>
            <tr>
              <th>Ground-truth pages missing from {labelA}</th>
              <td>{cov.missingGroundTruthA.length}</td>
            </tr>
            <tr>
              <th>Ground-truth pages missing from {labelB}</th>
              <td>{cov.missingGroundTruthB.length}</td>
            </tr>
          </tbody>
        </table>

        {#if cov.missingGroundTruthA.length || cov.missingGroundTruthB.length}
          <details>
            <summary>Which ground-truth pages are missing</summary>
            <ul>
              {#each cov.missingGroundTruthA as url}
                <li>{labelA}: {url}</li>
              {/each}
              {#each cov.missingGroundTruthB as url}
                <li>{labelB}: {url}</li>
              {/each}
            </ul>
          </details>
        {/if}
      </div>
    {/if}

    <div class="card">
      <h2>Retrieval</h2>
      <p class="section-desc">Computed by the collector from document-URL matches against the shared ground truth.</p>
      <table>
        <thead>
          <tr><th>Metric</th><th>{labelA}</th><th>{labelB}</th></tr>
        </thead>
        <tbody>
          {#each [['Recall@5', 'recallAt5'], ['Recall@10', 'recallAt10'], ['MRR', 'mrr'], ['nDCG', 'ndcg'], ['Hit@1', 'hitAt1'], ['Hit@5', 'hitAt5'], ['Hit@10', 'hitAt10']] as [label, key] (key)}
            {@const a = result.retrieval.a[key as keyof typeof result.retrieval.a]}
            {@const b = result.retrieval.b[key as keyof typeof result.retrieval.b]}
            {@const win = better(a, b)}
            <tr>
              <td>{label}</td>
              <td class:win={win === 'a'}>{fmt(a)}{win === 'a' ? ' ▲' : ''}</td>
              <td class:win={win === 'b'}>{fmt(b)}{win === 'b' ? ' ▲' : ''}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>Judge scores</h2>
      <p class="section-desc">
        1–5 scale. Rows the judge marked unanswerable from context are excluded from these means,
        matching the /quality methodology.
      </p>
      <table>
        <thead>
          <tr><th>Metric</th><th>{labelA}</th><th>{labelB}</th></tr>
        </thead>
        <tbody>
          {#each [['Groundedness', 'groundedness'], ['Completeness', 'completeness'], ['Correctness', 'correctness'], ['Judge mean', 'judgeMean']] as [label, key] (key)}
            {@const a = result.aggregates.a.judge[key as keyof typeof result.aggregates.a.judge]}
            {@const b = result.aggregates.b.judge[key as keyof typeof result.aggregates.b.judge]}
            {@const win = better(a, b)}
            <tr>
              <td>{label}</td>
              <td class:win={win === 'a'}>{fmt(a)}{win === 'a' ? ' ▲' : ''}</td>
              <td class:win={win === 'b'}>{fmt(b)}{win === 'b' ? ' ▲' : ''}</td>
            </tr>
          {/each}
          <tr>
            <td>Hallucination rate</td>
            <td class:win={hallucinationWin === 'a'}>{fmt(result.aggregates.a.hallucinationRate)}{hallucinationWin === 'a' ? ' ▲' : ''}</td>
            <td class:win={hallucinationWin === 'b'}>{fmt(result.aggregates.b.hallucinationRate)}{hallucinationWin === 'b' ? ' ▲' : ''}</td>
          </tr>
          <tr>
            <td>Answerable-from-context rate</td>
            <td class:win={answerableWin === 'a'}>{fmt(result.aggregates.a.answerableRate)}{answerableWin === 'a' ? ' ▲' : ''}</td>
            <td class:win={answerableWin === 'b'}>{fmt(result.aggregates.b.answerableRate)}{answerableWin === 'b' ? ' ▲' : ''}</td>
          </tr>
          <tr>
            <td>Questions judged</td>
            <td>{result.aggregates.a.total}</td>
            <td>{result.aggregates.b.total}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>Failure types</h2>
      <table>
        <thead>
          <tr><th>Type</th><th>{labelA}</th><th>{labelB}</th></tr>
        </thead>
        <tbody>
          {#each FAILURE_TYPES as ft (ft.key)}
            <tr>
              <td><span class="legend-dot {ft.cls}"></span>{ft.label}</td>
              <td>{result.aggregates.a.failureTypeCounts[ft.key] ?? 0}</td>
              <td>{result.aggregates.b.failureTypeCounts[ft.key] ?? 0}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>Latency</h2>
      <p class="section-desc">As reported by each system's own instrumentation.</p>
      <table>
        <thead>
          <tr><th>Metric</th><th>{labelA}</th><th>{labelB}</th></tr>
        </thead>
        <tbody>
          {#each [['Retrieval (mean ms)', 'retrievalMs'], ['Generation (mean ms)', 'generationMs'], ['Total (mean ms)', 'totalMs'], ['Total (p95 ms)', 'totalP95Ms']] as [label, key] (key)}
            {@const a = result.latency.a[key as keyof typeof result.latency.a]}
            {@const b = result.latency.b[key as keyof typeof result.latency.b]}
            {@const win = better(a, b, false)}
            <tr>
              <td>{label}</td>
              <td class:win={win === 'a'}>{fmt(a, 0)}{win === 'a' ? ' ▲' : ''}</td>
              <td class:win={win === 'b'}>{fmt(b, 0)}{win === 'b' ? ' ▲' : ''}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>
        Per-question
        <button class="link-btn" onclick={() => (showRows = !showRows)}>
          {showRows ? 'hide' : 'show'} ({result.pairedRows.length})
        </button>
      </h2>
      {#if showRows}
        <div class="scroll-x">
          <table>
            <thead>
              <tr>
                <th>Question</th>
                <th>{labelA} judge</th>
                <th>{labelA} recall@10</th>
                <th>{labelA} outcome</th>
                <th>{labelB} judge</th>
                <th>{labelB} recall@10</th>
                <th>{labelB} outcome</th>
              </tr>
            </thead>
            <tbody>
              {#each result.pairedRows as row (row.queryId)}
                <tr>
                  <td class="q">{row.query}</td>
                  <td>{fmt(row.a?.judgeMean, 2)}</td>
                  <td>{fmt(row.a?.recallAt10, 2)}</td>
                  <td>{row.a?.failureType ?? '—'}</td>
                  <td>{fmt(row.b?.judgeMean, 2)}</td>
                  <td>{fmt(row.b?.recallAt10, 2)}</td>
                  <td>{row.b?.failureType ?? '—'}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </div>

    <p class="saved">
      Saved as comparison <code>{result.id}</code> —
      <a href={`/api/compare/${result.id}`}>raw JSON</a>
    </p>
  {/if}

  {#if data.comparisons.length}
    <div class="card">
      <h2>Previous comparisons</h2>
      <ul class="prev-list">
        {#each data.comparisons as c (c.id)}
          <li>
            <a href={`/api/compare/${c.id}`}>{c.labelA} vs {c.labelB}</a>
            <span class="when">{new Date(c.createdAt).toLocaleString()}</span>
          </li>
        {/each}
      </ul>
    </div>
  {/if}
</div>

<style>
  .compare-page {
    padding: 24px;
    max-width: 90vw;
  }

  .page-header {
    margin-bottom: 24px;
  }

  .page-header h1 {
    font-size: 1.75rem;
    color: #fff;
    margin-bottom: 4px;
  }

  .subtitle {
    color: #888;
    font-size: 0.9rem;
    max-width: 70ch;
  }

  .section-desc {
    color: #888;
    font-size: 0.85rem;
    margin-bottom: 16px;
  }

  .card {
    background: #2d2d2d;
    border-radius: 8px;
    padding: 20px;
    margin-bottom: 24px;
  }

  .card h2 {
    font-size: 1.1rem;
    color: #fff;
    margin-bottom: 12px;
  }

  .upload {
    display: flex;
    gap: 20px;
    align-items: flex-end;
    flex-wrap: wrap;
  }

  .upload label {
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 0.85rem;
    color: #ccc;
  }

  .upload input[type='file'] {
    color: #ccc;
    font-size: 0.85rem;
  }

  button {
    background: #4da3ff;
    color: #10243a;
    border: none;
    border-radius: 6px;
    padding: 8px 18px;
    font-weight: 600;
    cursor: pointer;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .link-btn {
    background: none;
    color: #4da3ff;
    font-weight: 400;
    font-size: 0.85rem;
    padding: 0 0 0 8px;
  }

  table {
    border-collapse: collapse;
    width: 100%;
    font-size: 0.88rem;
  }

  th,
  td {
    border-bottom: 1px solid #3a3a3a;
    padding: 7px 12px;
    text-align: left;
    color: #ddd;
  }

  th {
    color: #999;
    font-weight: 600;
    font-size: 0.8rem;
  }

  td.win {
    color: #2ecc71;
    font-weight: 600;
  }

  td.q {
    max-width: 34ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .scroll-x {
    overflow-x: auto;
  }

  .legend-dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 3px;
    margin-right: 8px;
  }

  .legend-dot.normal { background: #2ecc71; }
  .legend-dot.gen-fail { background: #e74c3c; }
  .legend-dot.ret-fail { background: #f39c12; }
  .legend-dot.robust { background: #3498db; }
  .legend-dot.halluc { background: #9b59b6; }
  .legend-dot.not-ingested { background: #607d8b; }
  .legend-dot.unclassified { background: #666; }

  details {
    margin-top: 12px;
    font-size: 0.85rem;
    color: #ccc;
  }

  details summary {
    cursor: pointer;
    color: #4da3ff;
  }

  details ul {
    list-style: none;
    padding: 0;
    margin-top: 8px;
  }

  details li {
    padding: 4px 0;
    border-bottom: 1px solid #3a3a3a;
    word-break: break-all;
  }

  .error {
    color: #e74c3c;
    margin-top: 12px;
    font-size: 0.9rem;
  }

  .warn {
    background: rgba(243, 156, 18, 0.12);
    border-left: 3px solid #f39c12;
    color: #f0b357;
    padding: 12px 16px;
    border-radius: 4px;
    margin-bottom: 20px;
    font-size: 0.88rem;
  }

  .saved {
    color: #888;
    font-size: 0.85rem;
    margin-bottom: 24px;
  }

  .prev-list {
    list-style: none;
    padding: 0;
  }

  .prev-list li {
    display: flex;
    justify-content: space-between;
    padding: 7px 0;
    border-bottom: 1px solid #3a3a3a;
    font-size: 0.88rem;
  }

  .when {
    color: #888;
  }

  a {
    color: #4da3ff;
  }

  code {
    color: #ccc;
  }
</style>
