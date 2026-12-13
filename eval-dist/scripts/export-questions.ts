/**
 * Regenerate the shared question set that ships inside the collector image.
 *
 * Run from the repo root *before* building the image:
 *   bun run eval-dist/scripts/export-questions.ts
 *
 * Bump QUESTION_SET_VERSION whenever the questions or their ground-truth URLs
 * change — /compare warns when two reports carry different versions.
 */
import { writeFileSync } from 'node:fs';
import postgres from 'postgres';

// Connects directly rather than through src/lib/server/db/client.ts — that
// module imports `$env/dynamic/private`, which only resolves inside Vite, so it
// cannot be used from a standalone `bun run` script.
const sql = postgres({
  host: process.env.DATABASE_HOST || 'localhost',
  port: Number(process.env.DATABASE_PORT || 5432),
  database: process.env.DATABASE_NAME || 'web_rag_lab',
  username: process.env.DATABASE_USER || 'rag_user',
  password: process.env.DATABASE_PASSWORD || '',
});

const VERSION = process.env.QUESTION_SET_VERSION || 'v1';

interface Row {
  id: string;
  query: string;
  category: string | null;
  difficulty: string | null;
  expected_urls: string[];
}

const rows = await sql<Row[]>`
  SELECT tq.id, tq.query, tq.category, tq.difficulty,
    COALESCE(
      (SELECT jsonb_agg(d.url ORDER BY d.url)
       FROM documents d
       WHERE d.id::text = ANY(SELECT jsonb_array_elements_text(tq.expected_document_ids))),
      '[]'::jsonb
    ) AS expected_urls
  FROM test_queries tq
  ORDER BY tq.created_at ASC
`;

const out = {
  version: VERSION,
  queries: rows.map((r) => ({
    id: r.id,
    query: r.query,
    category: r.category,
    difficulty: r.difficulty,
    expectedUrls: r.expected_urls ?? [],
  })),
};

const missing = out.queries.filter((q) => q.expectedUrls.length === 0);
if (missing.length) {
  console.warn(
    `WARNING: ${missing.length} quer${missing.length === 1 ? 'y has' : 'ies have'} no ground-truth URLs ` +
      `and will score 0 recall for everyone: ${missing.map((q) => q.id).join(', ')}`
  );
}

writeFileSync(new URL('../seed/questions.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(
  `Wrote ${out.queries.length} queries (version ${VERSION}) to eval-dist/seed/questions.json`
);
process.exit(0);
