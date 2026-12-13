/**
 * Traditional Pipeline Retriever
 *
 * Hybrid search combining dense (pgvector) and sparse (BM25) retrieval.
 */

import { sql } from '$lib/server/db/client';
import { embed, sparseSimilarity } from '$lib/server/embeddings/bge-m3';
import { VECTOR_SEARCH_DEFAULTS, EMBEDDING_DIMENSION } from '$lib/config/database';
import type { SearchResult } from '$lib/types';
import { lexicalPrefix, lexicalTerms } from './evidence';

export interface RetrievalOptions {
  topK?: number;
  alpha?: number; // Weight for dense similarity (1 - alpha for sparse)
  minScore?: number;
  documentIds?: string[]; // Filter to specific documents
  maxPerDocument?: number; // Preserve page diversity for evidence expansion
}

const defaultOptions: Required<Omit<RetrievalOptions, 'documentIds'>> = {
  topK: VECTOR_SEARCH_DEFAULTS.matchCount,
  alpha: VECTOR_SEARCH_DEFAULTS.hybridAlpha,
  minScore: VECTOR_SEARCH_DEFAULTS.similarityThreshold,
  maxPerDocument: Infinity,
};

/**
 * Perform hybrid search combining dense and sparse retrieval
 */
export async function hybridSearch(
  query: string,
  options: RetrievalOptions = {}
): Promise<SearchResult[]> {
  const opts = { ...defaultOptions, ...options };

  // Get query embeddings
  const queryEmbedding = await embed(query);

  // Format embedding for pgvector
  const embeddingStr = `[${queryEmbedding.dense.join(',')}]`;

  // Build document filter if specified
  const docFilter = opts.documentIds?.length
    ? `AND tc.document_id = ANY(ARRAY[${opts.documentIds.map((id) => `'${id}'::uuid`).join(',')}])`
    : '';

  // Dense-only preselection used to hide exact names, numbers and branch pages
  // from the sparse reranker. Union dense, passage-text and page-title/URL
  // candidates before computing the final hybrid score.
  const fetchCount = opts.topK * 10;
  const queryTerms = lexicalTerms(query);
  const lexicalQuery = [...new Set(queryTerms.flatMap((term) =>
    term.length >= 5 ? [term, `${lexicalPrefix(term)}:*`] : [term]
  ))].join(' | ') || 'zzzznonexistentzzzz';

  const results = await sql`
    WITH dense_candidates AS (
      SELECT tc.id
      FROM traditional_chunks tc
      WHERE tc.dense_embedding IS NOT NULL ${sql.unsafe(docFilter)}
      ORDER BY tc.dense_embedding <=> ${embeddingStr}::vector
      LIMIT ${fetchCount}
    ), lexical_candidates AS (
      SELECT tc.id
      FROM traditional_chunks tc
      WHERE to_tsvector('simple', tc.content) @@ to_tsquery('simple', ${lexicalQuery})
      ${sql.unsafe(docFilter)}
      ORDER BY ts_rank_cd(to_tsvector('simple', tc.content), to_tsquery('simple', ${lexicalQuery})) DESC
      LIMIT ${fetchCount}
    ), source_candidates AS (
      SELECT tc.id
      FROM traditional_chunks tc
      JOIN documents d ON d.id = tc.document_id
      WHERE to_tsvector('simple', coalesce(d.title, '') || ' ' || d.url) @@ to_tsquery('simple', ${lexicalQuery})
      ${sql.unsafe(docFilter)}
      ORDER BY ts_rank_cd(to_tsvector('simple', coalesce(d.title, '') || ' ' || d.url), to_tsquery('simple', ${lexicalQuery})) DESC,
        tc.chunk_index ASC
      LIMIT ${fetchCount}
    ), candidates AS (
      SELECT id FROM dense_candidates
      UNION SELECT id FROM lexical_candidates
      UNION SELECT id FROM source_candidates
    )
    SELECT
      tc.id,
      tc.document_id,
      tc.content,
      tc.content_markdown,
      tc.sparse_vector,
      tc.metadata,
      tc.chunk_index,
      d.url as source_url,
      d.title as source_title,
      1 - (tc.dense_embedding <=> ${embeddingStr}::vector) as dense_score,
      ts_rank_cd(to_tsvector('simple', tc.content), to_tsquery('simple', ${lexicalQuery})) as lexical_score,
      ts_rank_cd(to_tsvector('simple', coalesce(d.title, '') || ' ' || d.url), to_tsquery('simple', ${lexicalQuery})) as source_score
    FROM candidates c
    JOIN traditional_chunks tc ON tc.id = c.id
    JOIN documents d ON tc.document_id = d.id
    WHERE tc.dense_embedding IS NOT NULL
  `;

  const sourceTerms = queryTerms.filter((term) => term.length >= 4);
  const sourceFrequency = new Map<string, Set<string>>();
  for (const row of results) {
    const source = `${row.source_title ?? ''} ${row.source_url}`.toLocaleLowerCase('de');
    const sourceWords = source.split(/[^\p{L}\p{N}]+/u);
    for (const term of sourceTerms) {
      if (!sourceWords.some((word) => word.startsWith(lexicalPrefix(term)))) continue;
      const docs = sourceFrequency.get(term) ?? new Set<string>();
      docs.add(row.document_id as string);
      sourceFrequency.set(term, docs);
    }
  }

  // Calculate hybrid scores
  const scoredResults = results.map((row) => {
    const sparseVector = (row.sparse_vector as Record<string, number>) || {};
    const sparseScore = sparseSimilarity(queryEmbedding.sparse, sparseVector);
    const denseScore = Number(row.dense_score);
    const lexicalScore = Number(row.lexical_score) || 0;
    const sourceScore = Number(row.source_score) || 0;
    const source = `${row.source_title ?? ''} ${row.source_url}`.toLocaleLowerCase('de');
    const sourceWords = source.split(/[^\p{L}\p{N}]+/u);
    const rareSourceMatch = sourceTerms.some((term) =>
      sourceFrequency.get(term)?.size === 1
      && sourceWords.some((word) => word.startsWith(lexicalPrefix(term))));
    const urlSlug = new URL(row.source_url as string).pathname.split('/').filter(Boolean).at(-1);
    const exactSlugMatch = sourceTerms.some((term) =>
      term.toLocaleLowerCase('de').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss') === urlSlug);

    const lexicalBoost = 0.1 * lexicalScore / (lexicalScore + 0.1);
    const sourceBoost = 0.15 * sourceScore / (sourceScore + 0.1);
    const hybridScore = opts.alpha * denseScore + (1 - opts.alpha) * sparseScore
      + lexicalBoost + sourceBoost + (rareSourceMatch ? 0.18 : 0) + (exactSlugMatch ? 0.2 : 0);

    return {
      id: row.id as string,
      documentId: row.document_id as string,
      content: row.content as string,
      contentMarkdown: row.content_markdown as string,
      metadata: row.metadata as Record<string, unknown>,
      sourceUrl: row.source_url as string,
      sourceTitle: row.source_title as string | null,
      denseScore,
      sparseScore,
      score: hybridScore,
    };
  });

  // Sort by hybrid score, optionally preserving page diversity for evidence
  // expansion. Filtering comes before the limit so weak results cannot consume
  // one of the requested slots.
  scoredResults.sort((a, b) => b.score - a.score);
  const filteredResults: typeof scoredResults = [];
  const perDocument = new Map<string, number>();
  const maxPerDocument = opts.maxPerDocument;
  for (const result of scoredResults) {
    if (result.score < opts.minScore) continue;
    const count = perDocument.get(result.documentId) ?? 0;
    if (count >= maxPerDocument) continue;
    filteredResults.push(result);
    perDocument.set(result.documentId, count + 1);
    if (filteredResults.length === opts.topK) break;
  }

  // Convert to SearchResult format
  return filteredResults.map((r) => ({
    id: r.id,
    content: r.content,
    score: r.score,
    documentId: r.documentId,
    metadata: r.metadata,
    sourceUrl: r.sourceUrl,
    sourceTitle: r.sourceTitle,
  }));
}

/**
 * Perform pure dense vector search
 */
export async function denseSearch(
  query: string,
  options: RetrievalOptions = {}
): Promise<SearchResult[]> {
  const opts = { ...defaultOptions, ...options };

  const queryEmbedding = await embed(query);
  const embeddingStr = `[${queryEmbedding.dense.join(',')}]`;

  const docFilter = opts.documentIds?.length
    ? `AND tc.document_id = ANY(ARRAY[${opts.documentIds.map((id) => `'${id}'::uuid`).join(',')}])`
    : '';

  const results = await sql`
    SELECT
      tc.id,
      tc.document_id,
      tc.content,
      tc.metadata,
      d.url as source_url,
      d.title as source_title,
      1 - (tc.dense_embedding <=> ${embeddingStr}::vector) as score
    FROM traditional_chunks tc
    JOIN documents d ON tc.document_id = d.id
    WHERE tc.dense_embedding IS NOT NULL
    ${sql.unsafe(docFilter)}
    ORDER BY tc.dense_embedding <=> ${embeddingStr}::vector
    LIMIT ${opts.topK}
  `;

  return results
    .filter((r) => (r.score as number) >= opts.minScore)
    .map((r) => ({
      id: r.id as string,
      content: r.content as string,
      score: r.score as number,
      documentId: r.document_id as string,
      metadata: r.metadata as Record<string, unknown>,
      sourceUrl: r.source_url as string,
      sourceTitle: r.source_title as string | null,
    }));
}

/**
 * Get chunk by ID
 */
export async function getChunkById(chunkId: string): Promise<SearchResult | null> {
  const results = await sql`
    SELECT
      tc.id,
      tc.document_id,
      tc.content,
      tc.metadata,
      d.url as source_url,
      d.title as source_title
    FROM traditional_chunks tc
    JOIN documents d ON tc.document_id = d.id
    WHERE tc.id = ${chunkId}
  `;

  if (results.length === 0) return null;

  const r = results[0];
  return {
    id: r.id as string,
    content: r.content as string,
    score: 1.0,
    documentId: r.document_id as string,
    metadata: r.metadata as Record<string, unknown>,
    sourceUrl: r.source_url as string,
    sourceTitle: r.source_title as string | null,
  };
}

/**
 * Get all chunks for a document
 */
export async function getChunksByDocumentId(documentId: string): Promise<SearchResult[]> {
  const results = await sql`
    SELECT
      tc.id,
      tc.document_id,
      tc.content,
      tc.metadata,
      tc.chunk_index,
      d.url as source_url,
      d.title as source_title
    FROM traditional_chunks tc
    JOIN documents d ON tc.document_id = d.id
    WHERE tc.document_id = ${documentId}
    ORDER BY tc.chunk_index
  `;

  return results.map((r) => ({
    id: r.id as string,
    content: r.content as string,
    score: 1.0,
    documentId: r.document_id as string,
    metadata: r.metadata as Record<string, unknown>,
    sourceUrl: r.source_url as string,
    sourceTitle: r.source_title as string | null,
  }));
}

/**
 * Count total chunks
 */
export async function countChunks(): Promise<number> {
  const result = await sql`
    SELECT COUNT(*) as count FROM traditional_chunks
  `;
  return Number(result[0].count);
}

/**
 * Count chunks by document
 */
export async function countChunksByDocument(documentId: string): Promise<number> {
  const result = await sql`
    SELECT COUNT(*) as count FROM traditional_chunks
    WHERE document_id = ${documentId}
  `;
  return Number(result[0].count);
}
