import { describe, it, expect } from 'vitest';
import { readReportsBody } from './request-body';

function jsonRequest(body: string): Request {
  return new Request('http://localhost/api/compare', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
}

/** Stands in for SvelteKit rejecting a body over BODY_SIZE_LIMIT. */
function throwingRequest(err: unknown): Request {
  return { json: async () => Promise.reject(err) } as unknown as Request;
}

describe('readReportsBody', () => {
  it('returns the parsed body when the JSON is well formed', async () => {
    const res = await readReportsBody(jsonRequest('{"reportA":{"x":1},"reportB":{}}'));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value).toEqual({ reportA: { x: 1 }, reportB: {} });
  });

  it('reports malformed JSON as a 400, not as missing fields', async () => {
    const res = await readReportsBody(jsonRequest('{"reportA":'));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(400);
      expect(res.message).toMatch(/valid JSON/i);
    }
  });

  it('reports an oversized body as 413 naming BODY_SIZE_LIMIT', async () => {
    const tooLarge = Object.assign(new Error('Content-length exceeds limit'), { status: 413 });
    const res = await readReportsBody(throwingRequest(tooLarge));
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(413);
      expect(res.message).toMatch(/BODY_SIZE_LIMIT/);
    }
  });

  it('treats a body-size error surfaced only as text as 413 too', async () => {
    // adapter-node has phrased this as a plain error in some versions.
    const res = await readReportsBody(
      throwingRequest(new Error('Content-length exceeds BODY_SIZE_LIMIT'))
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(413);
  });

  it('rejects a JSON body that is not an object', async () => {
    const res = await readReportsBody(jsonRequest('"just a string"'));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.status).toBe(400);
  });
});
