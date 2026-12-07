import { DomainError } from './types.js';

const encoder = new TextEncoder();

/**
 * Constant-time string comparison over UTF-8 bytes.
 * Works identically across Cloudflare Workers, Node.js, and browsers.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bearer ')) return null;
  const token = trimmed.slice(7).trim();
  return token.length > 0 ? token : null;
}

export function parseDeviceTokens(raw: string | undefined): Record<string, string> {
  if (!raw || raw.trim() === '') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.length > 0) {
        result[k] = v;
      }
    }
    return result;
  } catch {
    console.error('Failed to parse DEVICE_TOKENS JSON');
    return {};
  }
}

export function verifyDeviceAuth(
  authHeader: string | null | undefined,
  deviceId: string,
  deviceTokens: Record<string, string>,
): void {
  const token = extractBearerToken(authHeader);
  if (!token) {
    throw new DomainError('UNAUTHORIZED', 401, 'Missing or invalid Authorization Bearer token');
  }

  let matchedExpected = false;
  let matchedAnyDevice = false;

  for (const [id, secret] of Object.entries(deviceTokens)) {
    if (timingSafeEqual(token, secret)) {
      matchedAnyDevice = true;
      if (id === deviceId) {
        matchedExpected = true;
      }
    }
  }

  if (matchedExpected) {
    return;
  }
  if (matchedAnyDevice) {
    throw new DomainError('FORBIDDEN', 403, 'Bearer token does not match device_id');
  }
  throw new DomainError('UNAUTHORIZED', 401, 'Invalid device token');
}

export interface ViewerAuthResult {
  authenticated: boolean;
  devOpen: boolean;
}

export function checkViewerAuth(
  authHeader: string | null | undefined,
  cookieToken: string | null | undefined,
  viewerToken: string | undefined,
): ViewerAuthResult {
  if (!viewerToken || viewerToken.trim() === '') {
    return { authenticated: true, devOpen: true };
  }

  const bearer = extractBearerToken(authHeader);
  if (bearer && timingSafeEqual(bearer, viewerToken)) {
    return { authenticated: true, devOpen: false };
  }

  if (cookieToken && timingSafeEqual(cookieToken, viewerToken)) {
    return { authenticated: true, devOpen: false };
  }

  return { authenticated: false, devOpen: false };
}

export function requireViewerAuth(
  authHeader: string | null | undefined,
  cookieToken: string | null | undefined,
  viewerToken: string | undefined,
): void {
  const result = checkViewerAuth(authHeader, cookieToken, viewerToken);
  if (!result.authenticated) {
    throw new DomainError('UNAUTHORIZED', 401, 'Valid viewer authentication is required');
  }
}

export function verifyCronAuth(
  authHeader: string | null | undefined,
  cronSecret: string | undefined,
  allowDevCron: boolean,
): void {
  if (cronSecret && cronSecret.trim() !== '') {
    const token = extractBearerToken(authHeader);
    if (!token || !timingSafeEqual(token, cronSecret)) {
      throw new DomainError('UNAUTHORIZED', 401, 'Invalid or missing CRON_SECRET bearer token');
    }
    return;
  }

  if (allowDevCron) {
    return;
  }

  throw new DomainError(
    'FORBIDDEN',
    403,
    'Internal cron endpoint is disabled; set CRON_SECRET to enable it',
  );
}
