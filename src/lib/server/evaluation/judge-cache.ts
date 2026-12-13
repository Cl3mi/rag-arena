/**
 * Content-addressed cache for LLM-as-judge verdicts.
 *
 * The comparison flow judges each system against three others, so the same
 * (answer, context) pair is judged repeatedly. The judge is non-deterministic,
 * which would make one system's scores drift between views. Caching on content
 * makes every view consistent and cuts judge calls by roughly 4x.
 *
 * Null verdicts are deliberately not cached: a null means the judge call failed
 * or returned unparseable output, which is transient and should be retried.
 *
 * Caching does not make an individual verdict more accurate — it is the same
 * 3-run majority-vote estimate a fresh call would produce. What it buys is
 * cross-view consistency: a system's report content is fixed once and reused
 * across the three pairwise views it appears in, so content-addressing
 * guarantees the same question scores identically in every view. Without it, a
 * score gap between two views could be judge jitter rather than a real
 * difference. It cannot favour either system, precisely because the key contains
 * no system identifier: if two systems produced byte-identical
 * (question, answer, context), scoring them identically is correct.
 */
import { createHash } from 'node:crypto';
import { sql } from '$lib/server/db/client';
import type { JudgeScores } from '$lib/types';

export interface JudgeCacheInput {
  judgeModel: string;
  /**
   * Fingerprint of the judging procedure (rubric + run count + context
   * budget). Callers should pass `JUDGE_PROCEDURE` from `judge.ts`. Kept as a
   * plain string here (rather than importing it) so this module stays
   * dependency-free and uncoupled from judge.ts.
   */
  procedure: string;
  queryId: string;
  question: string;
  answer: string;
  context: string;
}

export interface JudgeCacheStore {
  get(key: string): Promise<JudgeScores | null>;
  set(key: string, input: JudgeCacheInput, scores: JudgeScores): Promise<void>;
}

/**
 * Fields are length-prefixed rather than delimiter-joined so that content
 * containing the delimiter cannot forge another entry's key.
 */
export function judgeCacheKey(input: JudgeCacheInput): string {
  const parts = [
    input.judgeModel,
    input.procedure,
    input.queryId,
    input.question,
    input.answer,
    input.context,
  ];
  const payload = parts.map((p) => `${p.length}:${p}`).join('');
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function createMemoryStore(): JudgeCacheStore {
  const map = new Map<string, JudgeScores>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async set(key, _input, scores) {
      map.set(key, scores);
    },
  };
}

export function createDbStore(): JudgeCacheStore {
  return {
    async get(key) {
      const rows = await sql`SELECT scores FROM judge_cache WHERE key = ${key} LIMIT 1`;
      return rows.length ? (rows[0].scores as JudgeScores) : null;
    },
    async set(key, input, scores) {
      // Under genuinely concurrent identical-content judging, both callers compute
      // a verdict, the DB keeps whichever INSERT lands first, and the loser's `set`
      // is a no-op — so the value that caller returns can briefly differ from what
      // is stored. DO NOTHING is still correct: overwriting would just swap one
      // equally-valid noisy majority-vote draw for another.
      await sql`
        INSERT INTO judge_cache (key, judge_model, query_id, scores)
        VALUES (${key}, ${input.judgeModel}, ${input.queryId}, ${JSON.stringify(scores)}::jsonb)
        ON CONFLICT (key) DO NOTHING
      `;
    },
  };
}

/** Return a cached verdict if present, otherwise judge and cache the result. */
export async function withJudgeCache(
  store: JudgeCacheStore,
  input: JudgeCacheInput,
  judge: () => Promise<JudgeScores | null>
): Promise<JudgeScores | null> {
  const key = judgeCacheKey(input);
  const cached = await store.get(key);
  if (cached) return cached;

  const scores = await judge();
  if (scores) await store.set(key, input, scores);
  return scores;
}
