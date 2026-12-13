import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('$env/dynamic/private', () => ({
  env: { LLM_PROVIDER: 'ollama', OLLAMA_URL: 'http://ollama:11434' },
}));

const { generate } = await import('./client');

describe('ollama generate', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ response: 'ok' }),
    })) as never;
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  const bodyOf = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  it('omits num_ctx when numCtx is not given', async () => {
    await generate({ model: 'm', prompt: 'p', temperature: 0.2, topP: 0.9, maxTokens: 10 });
    expect(bodyOf().options).not.toHaveProperty('num_ctx');
  });

  it('passes num_ctx through to ollama options', async () => {
    await generate({
      model: 'm', prompt: 'p', temperature: 0.2, topP: 0.9, maxTokens: 10, numCtx: 32768,
    });
    expect(bodyOf().options.num_ctx).toBe(32768);
  });

  it('still sends the existing options', async () => {
    await generate({ model: 'm', prompt: 'p', temperature: 0.2, topP: 0.9, maxTokens: 10, numCtx: 8192 });
    expect(bodyOf().options).toMatchObject({ temperature: 0.2, top_p: 0.9, num_predict: 10 });
  });
});
