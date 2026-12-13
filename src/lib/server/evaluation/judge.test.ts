import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/db/client', () => ({ sql: vi.fn() }));

const generate = vi.fn();
vi.mock('$lib/server/llm/client', () => ({
  generate,
  DEFAULT_JUDGE_MODEL: 'test-judge',
}));

const { judgeAnswer } = await import('./judge');

describe('judgeAnswer request shape', () => {
  beforeEach(() => {
    generate.mockReset();
    // Unparseable on purpose: we are asserting what we SEND, not what we parse.
    generate.mockResolvedValue('not-json');
  });

  it('sends numCtx so Ollama does not silently truncate the judge prompt', async () => {
    await judgeAnswer({ question: 'q', context: 'c', answer: 'a', runs: 1 });
    expect(generate).toHaveBeenCalled();
    expect(generate.mock.calls[0][0]).toMatchObject({ numCtx: 32768 });
  });

  it('truncates context to the 24000 judge budget, not the old 8000', async () => {
    await judgeAnswer({ question: 'q', context: 'x'.repeat(30000), answer: 'a', runs: 1 });
    const prompt = generate.mock.calls[0][0].prompt as string;
    expect(prompt).toContain('x'.repeat(24000));
    expect(prompt).not.toContain('x'.repeat(24001));
  });
});
