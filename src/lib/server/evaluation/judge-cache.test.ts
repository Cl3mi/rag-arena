import { describe, it, expect, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/db/client', () => ({ sql: vi.fn() }));

import { judgeCacheKey, createMemoryStore, withJudgeCache } from './judge-cache';
import type { JudgeScores } from '$lib/types';

const scores: JudgeScores = {
  groundedness: 4,
  completeness: 4,
  answerQuality: 4,
  hallucination: false,
  answerableFromContext: true,
};

const base = {
  judgeModel: 'qwen2.5:7b',
  procedure: 'proc-v1',
  queryId: 'q1',
  question: 'Q',
  answer: 'A',
  context: 'C',
};

describe('judgeCacheKey', () => {
  it('is stable for identical input', () => {
    expect(judgeCacheKey(base)).toBe(judgeCacheKey({ ...base }));
  });

  it('changes when any component changes', () => {
    const k = judgeCacheKey(base);
    expect(judgeCacheKey({ ...base, answer: 'B' })).not.toBe(k);
    expect(judgeCacheKey({ ...base, context: 'D' })).not.toBe(k);
    expect(judgeCacheKey({ ...base, queryId: 'q2' })).not.toBe(k);
    expect(judgeCacheKey({ ...base, judgeModel: 'llama3.2' })).not.toBe(k);
    expect(judgeCacheKey({ ...base, question: 'Q2' })).not.toBe(k);
    expect(judgeCacheKey({ ...base, procedure: 'proc-v2' })).not.toBe(k);
  });

  it('changes when only the procedure fingerprint changes', () => {
    expect(judgeCacheKey({ ...base, procedure: 'proc-v1' })).not.toBe(
      judgeCacheKey({ ...base, procedure: 'proc-v2' })
    );
  });

  it('changes when only the question changes', () => {
    expect(judgeCacheKey({ ...base, question: 'old wording' })).not.toBe(
      judgeCacheKey({ ...base, question: 'new wording' })
    );
  });

  it('does not collide when fields are shifted across the boundary', () => {
    expect(judgeCacheKey({ ...base, answer: 'A', context: 'C' })).not.toBe(
      judgeCacheKey({ ...base, answer: 'AC', context: '' })
    );
  });

  it('is a 64-char hex digest', () => {
    expect(judgeCacheKey(base)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('withJudgeCache', () => {
  it('calls the judge once and serves the second call from cache', async () => {
    const store = createMemoryStore();
    const judge = vi.fn(async () => scores);

    const first = await withJudgeCache(store, base, judge);
    const second = await withJudgeCache(store, base, judge);

    expect(first).toEqual(scores);
    expect(second).toEqual(scores);
    expect(judge).toHaveBeenCalledTimes(1);
  });

  it('calls the judge again for different content', async () => {
    const store = createMemoryStore();
    const judge = vi.fn(async () => scores);
    await withJudgeCache(store, base, judge);
    await withJudgeCache(store, { ...base, answer: 'other' }, judge);
    expect(judge).toHaveBeenCalledTimes(2);
  });

  it('does not cache a null verdict, so a transient failure can be retried', async () => {
    const store = createMemoryStore();
    const judge = vi.fn(async () => null);
    await withJudgeCache(store, base, judge);
    await withJudgeCache(store, base, judge);
    expect(judge).toHaveBeenCalledTimes(2);
  });
});
