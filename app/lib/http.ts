import { DEFAULT_MAX_PAYLOAD_BYTES, DomainError } from '../core/types.js';

export const VIEWER_COOKIE_NAME = 'hamwheel_viewer';
export const LANG_COOKIE_NAME = 'hamwheel_lang';
export const TZ_COOKIE_NAME = 'hamwheel_tz';

async function readBodyBytesWithLimit(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new DomainError(
        'PAYLOAD_TOO_LARGE',
        413,
        `Payload exceeds ${maxBytes} bytes limit`,
      );
    }
  }

  if (!request.body) {
    return new Uint8Array(0);
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new DomainError(
          'PAYLOAD_TOO_LARGE',
          413,
          `Payload exceeds ${maxBytes} bytes limit`,
        );
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore if already released
    }
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

export async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number = DEFAULT_MAX_PAYLOAD_BYTES,
): Promise<{ body: unknown; byteLength: number }> {
  const bytes = await readBodyBytesWithLimit(request, maxBytes);
  const byteLength = bytes.byteLength;

  const text = new TextDecoder('utf-8').decode(bytes);
  if (text.trim() === '') {
    throw new DomainError('VALIDATION_ERROR', 400, 'Request body is empty');
  }

  try {
    return { body: JSON.parse(text) as unknown, byteLength };
  } catch {
    throw new DomainError('VALIDATION_ERROR', 400, 'Malformed JSON body');
  }
}

export async function readOptionalJsonBody(
  request: Request,
  maxBytes: number = 8192,
): Promise<Record<string, unknown>> {
  const bytes = await readBodyBytesWithLimit(request, maxBytes);
  if (bytes.byteLength === 0) return {};
  const text = new TextDecoder('utf-8').decode(bytes).trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DomainError('VALIDATION_ERROR', 400, 'Request body must be a JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw new DomainError('VALIDATION_ERROR', 400, 'Malformed JSON body');
  }
}

export function errorResponse(err: unknown): Response {
  if (err instanceof DomainError) {
    return Response.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status },
    );
  }

  console.error('Unhandled Hamwheel backend error:', err);
  return Response.json(
    {
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Temporary server or database error',
      },
    },
    { status: 503 },
  );
}

export function getCookieValue(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eqIdx + 1).trim());
      } catch {
        return part.slice(eqIdx + 1).trim();
      }
    }
  }
  return null;
}

export function buildViewerCookieHeader(
  token: string,
  isHttps: boolean,
  clear = false,
): string {
  const attrs = [
    `${VIEWER_COOKIE_NAME}=${clear ? '' : encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    clear ? 'Max-Age=0' : 'Max-Age=2592000',
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildLangCookieHeader(lang: 'en' | 'ja', isHttps: boolean): string {
  const attrs = [
    `${LANG_COOKIE_NAME}=${lang}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=31536000',
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}

export function buildTzCookieHeader(tz: string, isHttps: boolean): string {
  const attrs = [
    `${TZ_COOKIE_NAME}=${encodeURIComponent(tz)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=31536000',
  ];
  if (isHttps) {
    attrs.push('Secure');
  }
  return attrs.join('; ');
}
