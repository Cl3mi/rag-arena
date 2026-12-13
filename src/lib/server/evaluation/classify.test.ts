import { describe, it, expect, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/db/client', () => ({ sql: vi.fn() }));
vi.mock('$lib/server/llm/client', () => ({
  generate: vi.fn(),
  DEFAULT_JUDGE_MODEL: 'test-judge',
}));

const { classifyFailureType } = await import('./judge');

describe('classifyFailureType with notIngested', () => {
  it('returns not_ingested ahead of every other signal', () => {
    expect(classifyFailureType(0, 1, true, false, true)).toBe('not_ingested');
    expect(classifyFailureType(1, 5, false, true, true)).toBe('not_ingested');
  });

  it('returns not_ingested even when recall is null', () => {
    expect(classifyFailureType(null, 0, false, undefined, true)).toBe('not_ingested');
  });

  it('is unchanged when notIngested is false or omitted', () => {
    expect(classifyFailureType(1, 4, false, true, false)).toBe('normal');
    expect(classifyFailureType(1, 4, false, true)).toBe('normal');
    expect(classifyFailureType(0, 1, false, true)).toBe('retrieval_failure');
    expect(classifyFailureType(1, 1, false, true)).toBe('generation_failure');
    expect(classifyFailureType(0, 4, false, true)).toBe('robust_generation');
    expect(classifyFailureType(1, 4, true, true)).toBe('hallucination_failure');
    expect(classifyFailureType(null, 4, false, true)).toBeNull();
  });
});
