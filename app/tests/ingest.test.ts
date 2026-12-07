import { describe, expect, it } from 'vitest';
import {
  foldPulsesToBins,
  validateBinsPayload,
  validatePayloadSize,
  validatePulsesPayload,
} from '../core/ingest.js';
import { DomainError } from '../core/types.js';

describe('core/ingest', () => {
  it('enforces 32 KB payload size guard with HTTP 413', () => {
    expect(() => validatePayloadSize(32_768)).not.toThrow();
    try {
      validatePayloadSize(32_769);
      expect.fail('Expected PAYLOAD_TOO_LARGE');
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).status).toBe(413);
      expect((err as DomainError).code).toBe('PAYLOAD_TOO_LARGE');
    }
  });

  it('validates bins payload bounds and min_dt_ms constraints', () => {
    const valid = validateBinsPayload({
      v: 1,
      device_id: 'wheel-01',
      fw: '0.1.0',
      seq: 10,
      now_ms: 120_000,
      bins: [
        { end_ms: 60_000, rev: 12, min_dt_ms: 320 },
        { end_ms: 120_000, rev: 0, min_dt_ms: null },
      ],
    });
    expect(valid.bins).toHaveLength(2);

    // > 120 bins rejected
    const tooMany = Array.from({ length: 121 }, (_, i) => ({
      end_ms: (i + 1) * 1000,
      rev: 1,
      min_dt_ms: 500,
    }));
    expect(() =>
      validateBinsPayload({
        v: 1,
        device_id: 'wheel-01',
        seq: 121,
        now_ms: 200_000,
        bins: tooMany,
      }),
    ).toThrow(/1..120/);

    // end_ms > now_ms rejected
    expect(() =>
      validateBinsPayload({
        v: 1,
        device_id: 'wheel-01',
        seq: 1,
        now_ms: 60_000,
        bins: [{ end_ms: 61_000, rev: 1, min_dt_ms: 400 }],
      }),
    ).toThrow(/end_ms/);

    // non-null min_dt_ms when rev == 0 rejected
    expect(() =>
      validateBinsPayload({
        v: 1,
        device_id: 'wheel-01',
        seq: 1,
        now_ms: 60_000,
        bins: [{ end_ms: 60_000, rev: 0, min_dt_ms: 300 }],
      }),
    ).toThrow(/rev is 0/);

    // min_dt_ms out of range rejected
    expect(() =>
      validateBinsPayload({
        v: 1,
        device_id: 'wheel-01',
        seq: 1,
        now_ms: 60_000,
        bins: [{ end_ms: 60_000, rev: 2, min_dt_ms: 60_001 }],
      }),
    ).toThrow(/1..60000/);
  });

  it('folds raw pulses into 1-minute bins with 15 ms debounce', () => {
    const baseMs = Date.UTC(2026, 11, 8, 1, 23, 0, 0);
    const pulses = validatePulsesPayload([
      { device_id: 'sim-01', t: new Date(baseMs + 1000).toISOString() }, // accepted (first)
      { device_id: 'sim-01', t: new Date(baseMs + 1010).toISOString() }, // debounced (10ms < 15ms)
      { device_id: 'sim-01', t: new Date(baseMs + 1014).toISOString() }, // debounced (14ms < 15ms)
      { device_id: 'sim-01', t: new Date(baseMs + 1350).toISOString() }, // accepted (dt = 350ms)
      { device_id: 'sim-01', t: new Date(baseMs + 1650).toISOString() }, // accepted (dt = 300ms)
      // Isolated pulse 90s later -> next minute bin, minDtMs should be null (> 60000ms idle)
      { device_id: 'sim-01', t: new Date(baseMs + 91_650).toISOString() },
    ]);

    const folded = foldPulsesToBins(pulses);
    expect(folded.pulsesProcessed).toBe(4);
    expect(folded.pulsesDebounced).toBe(2);

    const bins = folded.binsByDevice.get('sim-01')!;
    expect(bins).toHaveLength(2);
    expect(bins[0]).toEqual({
      deviceId: 'sim-01',
      binEndTs: Math.floor(Date.UTC(2026, 11, 8, 1, 24, 0) / 1000),
      rev: 3,
      minDtMs: 300,
    });
    expect(bins[1]).toEqual({
      deviceId: 'sim-01',
      binEndTs: Math.floor(Date.UTC(2026, 11, 8, 1, 25, 0) / 1000),
      rev: 1,
      minDtMs: null,
    });
  });
});
