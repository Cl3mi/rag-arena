import { describe, it, expect, vi } from 'vitest';

vi.mock('$env/dynamic/private', () => ({ env: {} }));
vi.mock('$lib/server/pipeline/traditional/retriever', () => ({
  hybridSearch: vi.fn(async () => [
    { id: '1', documentId: 'd', metadata: {}, content: 'A'.repeat(300), score: 0.9, sourceUrl: 'https://x.tld/a', sourceTitle: 'A' },
    { id: '2', documentId: 'd', metadata: {}, content: 'B', score: 0.8, sourceUrl: 'https://x.tld/a', sourceTitle: 'A' },
  ]),
  getChunksByDocumentId: vi.fn(async () => [
    { id: '3', documentId: 'd', metadata: { sectionTitle: 'Kontakt' }, content: 'Telefon: +43 123 456.', score: 1, sourceUrl: 'https://x.tld/a', sourceTitle: 'A' },
  ]),
}));
vi.mock('$lib/server/pipeline/facts/retriever', () => ({ searchFacts: vi.fn(async () => []) }));
vi.mock('$lib/server/pipeline/llm/retriever', () => ({ searchLLMChunks: vi.fn(async () => []) }));
vi.mock('$lib/server/llm/client', () => ({
  generate: vi.fn(async () => 'antwort'),
  listModels: vi.fn(async () => []),
  DEFAULT_MODEL: 'generator',
  ACTIVE_PROVIDER: 'openai',
  LLMError: class LLMError extends Error {},
}));
vi.mock('$lib/server/chat/conversations', () => ({
  createSession: vi.fn(async () => 's1'),
  saveMessage: vi.fn(async () => 'c1'),
}));

import { POST } from './+server';

async function call(body: unknown) {
  const request = new Request('http://localhost/api/chat', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await POST({ request } as any);
  return res.json();
}

describe('/api/chat debug flag', () => {
  it('omits debug by default and keeps truncated, deduped sources', async () => {
    const data = await call({ message: 'Frage', evidenceFirst: false });
    expect(data.debug).toBeUndefined();
    expect(data.sources).toHaveLength(1);
    expect(data.sources[0].content.length).toBeLessThanOrEqual(203);
  });

  it('returns full, undeduplicated, ranked contexts when debug is true', async () => {
    const data = await call({ message: 'Frage', debug: true, evidenceFirst: false });
    expect(data.response).toBe('antwort');
    expect(data.debug.contexts).toHaveLength(2);
    expect(data.debug.contexts[0]).toMatchObject({ rank: 1, url: 'https://x.tld/a', score: 0.9 });
    expect(data.debug.contexts[0].content).toHaveLength(300);
    expect(data.debug.contexts[1].rank).toBe(2);
  });

  it('uses source-attributed evidence by default', async () => {
    const data = await call({ message: 'Welche Telefonnummer?', debug: true });
    expect(data.response).toBe('antwort');
    expect(data.debug.contexts).toHaveLength(1);
    expect(data.debug.contexts[0].content).toContain('Kontakt');
    expect(data.debug.contexts[0].content).toContain('Telefon: +43 123 456.');
    expect(data.debug.contexts[0].url).toBe('https://x.tld/a');
  });
});
