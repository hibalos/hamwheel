import { describe, expect, it, vi } from 'vitest';
import {
  checkViewerAuth,
  parseDeviceTokens,
  requireViewerAuth,
  timingSafeEqual,
  verifyCronAuth,
  verifyDeviceAuth,
} from '../core/auth.js';
import { DomainError } from '../core/types.js';

describe('core/auth', () => {
  it('compares tokens in constant time', () => {
    expect(timingSafeEqual('secret-123', 'secret-123')).toBe(true);
    expect(timingSafeEqual('secret-123', 'secret-124')).toBe(false);
    expect(timingSafeEqual('short', 'longer-secret')).toBe(false);
  });

  it('enforces 401 for missing/invalid device tokens and 403 for device_id mismatch', () => {
    const tokens = parseDeviceTokens('{"wheel-01":"tok-1","wheel-02":"tok-2"}');

    expect(() => verifyDeviceAuth('Bearer tok-1', 'wheel-01', tokens)).not.toThrow();

    // Missing header -> 401
    try {
      verifyDeviceAuth(null, 'wheel-01', tokens);
      expect.fail('Expected 401');
    } catch (err) {
      expect((err as DomainError).status).toBe(401);
    }

    // Wrong token -> 401
    try {
      verifyDeviceAuth('Bearer wrong', 'wheel-01', tokens);
      expect.fail('Expected 401');
    } catch (err) {
      expect((err as DomainError).status).toBe(401);
    }

    // Valid token belonging to wheel-02 used for wheel-01 -> 403
    try {
      verifyDeviceAuth('Bearer tok-2', 'wheel-01', tokens);
      expect.fail('Expected 403');
    } catch (err) {
      expect((err as DomainError).status).toBe(403);
      expect((err as DomainError).code).toBe('FORBIDDEN');
    }
  });

  it('handles viewer auth (open in dev when unset, bearer or cookie when set)', () => {
    expect(checkViewerAuth(null, null, undefined)).toEqual({ authenticated: true, devOpen: true });
    expect(checkViewerAuth(null, null, 'viewer-secret')).toEqual({
      authenticated: false,
      devOpen: false,
    });
    expect(checkViewerAuth('Bearer viewer-secret', null, 'viewer-secret')).toEqual({
      authenticated: true,
      devOpen: false,
    });
    expect(checkViewerAuth(null, 'viewer-secret', 'viewer-secret')).toEqual({
      authenticated: true,
      devOpen: false,
    });
    expect(() => requireViewerAuth(null, null, 'viewer-secret')).toThrow(DomainError);
  });

  it('handles internal cron auth via CRON_SECRET or ALLOW_DEV_CRON', () => {
    // Secret set -> requires Bearer match
    expect(() => verifyCronAuth('Bearer cron-xyz', 'cron-xyz', false)).not.toThrow();
    expect(() => verifyCronAuth('Bearer wrong', 'cron-xyz', true)).toThrow(DomainError);

    // Secret unset + allowDevCron=false -> 403
    try {
      verifyCronAuth(null, undefined, false);
      expect.fail('Expected 403');
    } catch (err) {
      expect((err as DomainError).status).toBe(403);
    }

    // Secret unset + allowDevCron=true -> allowed
    expect(() => verifyCronAuth(null, undefined, true)).not.toThrow();
  });

  it('logs a non-sensitive error when DEVICE_TOKENS JSON is malformed', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(parseDeviceTokens('{bad-json-with-secret-value}')).toEqual({});
      expect(errorSpy).toHaveBeenCalledWith('Failed to parse DEVICE_TOKENS JSON');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
