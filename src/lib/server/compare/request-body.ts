/**
 * Reads the two-report POST body, distinguishing "too large" from "malformed".
 *
 * adapter-node enforces BODY_SIZE_LIMIT (512 KB by default) before the handler
 * sees the body. Catching that blindly reports it as a missing-field validation
 * error, which sends the operator hunting through a perfectly valid report — so
 * the two failures are separated here.
 */

export type ReadResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: number; message: string };

function isBodySizeError(err: unknown): boolean {
  const e = err as { status?: number; message?: string };
  if (e?.status === 413) return true;
  return /body_size_limit|content-length exceeds|request entity too large|payload too large/i.test(
    e?.message ?? ''
  );
}

export async function readReportsBody(request: Request): Promise<ReadResult> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch (err) {
    if (isBodySizeError(err)) {
      return {
        ok: false,
        status: 413,
        message:
          'Reports too large for the server body limit. Raise BODY_SIZE_LIMIT ' +
          '(bytes) on the app server and retry — the default is 512 KB.',
      };
    }
    return { ok: false, status: 400, message: 'Request body is not valid JSON' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, status: 400, message: 'Request body must be a JSON object' };
  }

  return { ok: true, value: parsed as Record<string, unknown> };
}
