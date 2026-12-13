import { describe, it, expect, vi, beforeEach } from 'vitest';

const env = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/private', () => ({ env }));
vi.mock('@xenova/transformers', () => ({ pipeline: vi.fn() }));

import { embedDense } from './bge-m3';

function mockFetch() {
  const fetchMock = vi.fn(async (..._args: unknown[]) =>
    new Response(JSON.stringify({ data: [{ embedding: [0.1, 0.2] }] }), { status: 200 })
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('embedDense with EMBEDDING_PROVIDER=openai', () => {
  beforeEach(() => {
    for (const k of Object.keys(env)) delete env[k];
    Object.assign(env, {
      EMBEDDING_PROVIDER: 'openai',
      OPENAI_API_KEY: 'local',
      OPENAI_EMBEDDING_MODEL: 'bge-m3',
    });
  });

  it('uses OPENAI_EMBEDDING_BASE_URL when set (trailing slash tolerated)', async () => {
    env.OPENAI_EMBEDDING_BASE_URL = 'http://127.0.0.1:4000/v1/';
    const fetchMock = mockFetch();
    expect(await embedDense('Hallo')).toEqual([0.1, 0.2]);
    expect(fetchMock.mock.calls[0][0]).toBe('http://127.0.0.1:4000/v1/embeddings');
  });

  it('defaults to api.openai.com', async () => {
    const fetchMock = mockFetch();
    await embedDense('Hallo');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/embeddings');
  });
});
