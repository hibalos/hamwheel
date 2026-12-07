import { describe, expect, it } from 'vitest';
import {
  getBinHourIndex,
  getDayForTimestamp,
  getHourIndex,
  getLogicalDayWindow,
  getPreviousCompletedDay,
  reconstructBins,
} from '../core/time.js';
import { DomainError } from '../core/types.js';

describe('core/time', () => {
  it('reconstructs wall-clock minute boundaries from monotonic uptime', () => {
    // 2026-12-07T15:02:03.200Z
    const recvEpochMs = Date.UTC(2026, 11, 7, 15, 2, 3, 200);
    const bins = reconstructBins(
      'wheel-01',
      86_400_000,
      [
        { end_ms: 86_340_000, rev: 17, min_dt_ms: 310 },
        { end_ms: 86_400_000, rev: 0, min_dt_ms: null },
      ],
      recvEpochMs,
    );

    expect(bins).toEqual([
      {
        deviceId: 'wheel-01',
        binEndTs: Math.floor(Date.UTC(2026, 11, 7, 15, 1, 0) / 1000),
        rev: 17,
        minDtMs: 310,
      },
      {
        deviceId: 'wheel-01',
        binEndTs: Math.floor(Date.UTC(2026, 11, 7, 15, 2, 0) / 1000),
        rev: 0,
        minDtMs: null,
      },
    ]);
  });

  it('prefers explicit end_ts when provided', () => {
    const recvEpochMs = Date.UTC(2026, 11, 7, 15, 10, 0);
    const explicitTs = Math.floor(Date.UTC(2026, 11, 7, 14, 0, 12) / 1000);
    const bins = reconstructBins(
      'sim-01',
      120_000,
      [{ end_ts: explicitTs, rev: 42, min_dt_ms: 280 }],
      recvEpochMs,
    );

    expect(bins[0].binEndTs).toBe(Math.floor(Date.UTC(2026, 11, 7, 14, 0, 0) / 1000));
  });

  it('resolves same-batch rounding collisions caused by jitter (+60s)', () => {
    // Place bin0 at +28s (rounds down to 15:00) and bin1 at +86s (58s later, also near boundary)
    // Choose recvEpochMs such that:
    // bin0 absEndMs = 15:00:29.000 -> rounds to 15:00:00
    // bin1 absEndMs = 15:00:29.000 + 55_000 = 15:01:24.000 -> rounds to 15:01:00 (no collision)
    // To force collision on same rounded minute with >= 55000ms separation:
    // bin0 absEndMs = 15:00:31.000 -> rounds to 15:01:00
    // bin1 absEndMs = 15:00:31.000 + 57_000 = 15:01:28.000 -> also rounds to 15:01:00!
    const recvEpochMs = Date.UTC(2026, 11, 7, 15, 1, 28, 0);
    const bins = reconstructBins(
      'wheel-01',
      100_000,
      [
        { end_ms: 43_000, rev: 10, min_dt_ms: 400 },
        { end_ms: 100_000, rev: 12, min_dt_ms: 390 },
      ],
      recvEpochMs,
    );

    expect(bins[0].binEndTs).toBe(Math.floor(Date.UTC(2026, 11, 7, 15, 1, 0) / 1000));
    expect(bins[1].binEndTs).toBe(Math.floor(Date.UTC(2026, 11, 7, 15, 2, 0) / 1000));
  });

  it('rejects timestamps further than +60s in the future', () => {
    const recvEpochMs = Date.UTC(2026, 11, 7, 15, 0, 0);
    const futureTs = Math.floor(Date.UTC(2026, 11, 7, 15, 1, 5) / 1000);

    expect(() =>
      reconstructBins(
        'wheel-01',
        60_000,
        [{ end_ts: futureTs, rev: 5, min_dt_ms: 500 }],
        recvEpochMs,
      ),
    ).toThrow(DomainError);
  });

  it('computes logical day windows accurately for UTC, Asia/Tokyo, and DST transitions', () => {
    const utcWin = getLogicalDayWindow('2026-12-07', 'UTC', 12);
    expect(utcWin.windowStartIso).toBe('2026-12-07T12:00:00Z');
    expect(utcWin.windowEndIso).toBe('2026-12-08T12:00:00Z');
    expect(utcWin.endTs - utcWin.startTs).toBe(86_400);

    const jstWin = getLogicalDayWindow('2026-12-07', 'Asia/Tokyo', 12);
    expect(jstWin.windowStartIso).toBe('2026-12-07T12:00:00+09:00');
    expect(jstWin.windowEndIso).toBe('2026-12-08T12:00:00+09:00');
    expect(jstWin.startTs).toBe(Math.floor(Date.UTC(2026, 11, 7, 3, 0, 0) / 1000));
    expect(jstWin.endTs).toBe(Math.floor(Date.UTC(2026, 11, 8, 3, 0, 0) / 1000));

    // US DST spring forward: 2026-03-08 02:00 America/New_York -> 23-hour logical day
    const dstSpring = getLogicalDayWindow('2026-03-07', 'America/New_York', 12);
    expect(dstSpring.endTs - dstSpring.startTs).toBe(23 * 3600);
    expect(dstSpring.windowStartIso).toBe('2026-03-07T12:00:00-05:00');
    expect(dstSpring.windowEndIso).toBe('2026-03-08T12:00:00-04:00');
  });

  it('computes logical day and hourly indices starting at day_cutoff_hour', () => {
    // 2026-12-08 12:05 JST = 2026-12-08 03:05 UTC
    const jstNoonFive = Math.floor(Date.UTC(2026, 11, 8, 3, 5, 0) / 1000);
    expect(getDayForTimestamp(jstNoonFive, 'Asia/Tokyo', 12)).toBe('2026-12-08');
    expect(getPreviousCompletedDay(jstNoonFive, 'Asia/Tokyo', 12)).toBe('2026-12-07');

    // 2026-12-08 11:59 JST still belongs to logical day 2026-12-07
    const jstBeforeCutoff = Math.floor(Date.UTC(2026, 11, 8, 2, 59, 0) / 1000);
    expect(getDayForTimestamp(jstBeforeCutoff, 'Asia/Tokyo', 12)).toBe('2026-12-07');

    // Hour indices for cutoff 12
    const utc12 = Math.floor(Date.UTC(2026, 11, 7, 12, 0, 0) / 1000);
    const utc00 = Math.floor(Date.UTC(2026, 11, 8, 0, 0, 0) / 1000);
    const utc11 = Math.floor(Date.UTC(2026, 11, 8, 11, 0, 0) / 1000);
    expect(getHourIndex(utc12, 'UTC', 12)).toBe(0);
    expect(getHourIndex(utc00, 'UTC', 12)).toBe(12);
    expect(getHourIndex(utc11, 'UTC', 12)).toBe(23);

    // Bin ending at 13:00:00 represents 12:59..13:00 -> hour index 0
    expect(getBinHourIndex(Math.floor(Date.UTC(2026, 11, 7, 13, 0, 0) / 1000), 'UTC', 12)).toBe(0);
    // Bin ending at next day 12:00:00 represents 11:59..12:00 -> hour index 23
    expect(getBinHourIndex(Math.floor(Date.UTC(2026, 11, 8, 12, 0, 0) / 1000), 'UTC', 12)).toBe(
      23,
    );
  });
});
