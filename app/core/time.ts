import {
  DEFAULT_FUTURE_GUARD_SEC,
  DomainError,
  type BinInput,
  type NormalizedBin,
} from './types.js';

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  offsetMinutes: number;
}

export interface LogicalDayWindow {
  day: string;
  timezone: string;
  dayCutoffHour: number;
  startTs: number;
  endTs: number;
  windowStartIso: string;
  windowEndIso: string;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      throw new DomainError('VALIDATION_ERROR', 400, `Invalid IANA timezone: ${timeZone}`);
    }
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone || typeof timeZone !== 'string' || timeZone.trim() === '') return false;
  try {
    getFormatter(timeZone.trim());
    return true;
  } catch {
    return false;
  }
}

export function parseDateString(day: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(day);
  if (!match) {
    throw new DomainError('VALIDATION_ERROR', 400, `Invalid day format (expected YYYY-MM-DD): ${day}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const d = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, d));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== d
  ) {
    throw new DomainError('VALIDATION_ERROR', 400, `Invalid calendar date: ${day}`);
  }
  return { year, month, day: d };
}

export function formatDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function addCalendarDays(day: string, deltaDays: number): string {
  const parsed = parseDateString(day);
  const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + deltaDays));
  return formatDateParts(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function getZonedParts(epochMs: number, timeZone: string): ZonedDateParts {
  const fmt = getFormatter(timeZone);
  const parts = fmt.formatToParts(new Date(epochMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let second = 0;

  for (const part of parts) {
    switch (part.type) {
      case 'year':
        year = Number(part.value);
        break;
      case 'month':
        month = Number(part.value);
        break;
      case 'day':
        day = Number(part.value);
        break;
      case 'hour':
        hour = Number(part.value);
        break;
      case 'minute':
        minute = Number(part.value);
        break;
      case 'second':
        second = Number(part.value);
        break;
    }
  }
  if (hour === 24) {
    hour = 0;
  }

  const asUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const truncatedEpochMs = Math.floor(epochMs / 1000) * 1000;
  const offsetMinutes = Math.round((asUtcMs - truncatedEpochMs) / 60000);

  return { year, month, day, hour, minute, second, offsetMinutes };
}

export function zonedWallTimeToEpochSec(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): number {
  const utcGuessMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const pass1 = getZonedParts(utcGuessMs, timeZone);
  const candidateMs = utcGuessMs - pass1.offsetMinutes * 60000;
  const pass2 = getZonedParts(candidateMs, timeZone);
  const refinedMs = utcGuessMs - pass2.offsetMinutes * 60000;
  return Math.floor(refinedMs / 1000);
}

export function formatIsoInTimeZone(epochSec: number, timeZone: string): string {
  const p = getZonedParts(epochSec * 1000, timeZone);
  const datePart = formatDateParts(p.year, p.month, p.day);
  const timePart = `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}:${String(p.second).padStart(2, '0')}`;
  if (p.offsetMinutes === 0) {
    return `${datePart}T${timePart}Z`;
  }
  const sign = p.offsetMinutes >= 0 ? '+' : '-';
  const absMin = Math.abs(p.offsetMinutes);
  const oh = String(Math.floor(absMin / 60)).padStart(2, '0');
  const om = String(absMin % 60).padStart(2, '0');
  return `${datePart}T${timePart}${sign}${oh}:${om}`;
}

export function getLogicalDayWindow(
  day: string,
  timeZone: string,
  dayCutoffHour: number,
): LogicalDayWindow {
  if (!Number.isInteger(dayCutoffHour) || dayCutoffHour < 0 || dayCutoffHour > 23) {
    throw new DomainError('VALIDATION_ERROR', 400, 'day_cutoff_hour must be an integer 0..23');
  }
  const startDate = parseDateString(day);
  const nextDayStr = addCalendarDays(day, 1);
  const endDate = parseDateString(nextDayStr);

  const startTs = zonedWallTimeToEpochSec(
    startDate.year,
    startDate.month,
    startDate.day,
    dayCutoffHour,
    0,
    0,
    timeZone,
  );
  const endTs = zonedWallTimeToEpochSec(
    endDate.year,
    endDate.month,
    endDate.day,
    dayCutoffHour,
    0,
    0,
    timeZone,
  );

  return {
    day,
    timezone: timeZone,
    dayCutoffHour,
    startTs,
    endTs,
    windowStartIso: formatIsoInTimeZone(startTs, timeZone),
    windowEndIso: formatIsoInTimeZone(endTs, timeZone),
  };
}

export function getDayForTimestamp(
  epochSec: number,
  timeZone: string,
  dayCutoffHour: number,
): string {
  const parts = getZonedParts(epochSec * 1000, timeZone);
  const localDate = formatDateParts(parts.year, parts.month, parts.day);
  if (parts.hour < dayCutoffHour) {
    return addCalendarDays(localDate, -1);
  }
  return localDate;
}

export function getPreviousCompletedDay(
  nowEpochSec: number,
  timeZone: string,
  dayCutoffHour: number,
): string {
  const currentDay = getDayForTimestamp(nowEpochSec, timeZone, dayCutoffHour);
  return addCalendarDays(currentDay, -1);
}

/**
 * Returns the 0..23 hourly bucket index starting from dayCutoffHour
 * for an arbitrary UTC epoch timestamp in seconds.
 */
export function getHourIndex(
  epochSec: number,
  timeZone: string,
  dayCutoffHour: number,
): number {
  const parts = getZonedParts(epochSec * 1000, timeZone);
  return (parts.hour - dayCutoffHour + 24) % 24;
}

/**
 * Returns the 0..23 hourly bucket index for a 1-minute bin ending at `binEndTs`.
 * Uses `binEndTs - 60` (the bin's interval start) so bins ending at HH:00:00
 * belong to hour (HH - 1).
 */
export function getBinHourIndex(
  binEndTs: number,
  timeZone: string,
  dayCutoffHour: number,
): number {
  return getHourIndex(binEndTs - 60, timeZone, dayCutoffHour);
}

/**
 * Reconstructs wall-clock UTC minute boundaries from monotonic uptime bins
 * (or explicit `end_ts`), applies the future-timestamp guard, and resolves
 * same-batch jitter collisions.
 */
export function reconstructBins(
  deviceId: string,
  nowMs: number,
  bins: BinInput[],
  recvEpochMs: number,
  options: { futureGuardSec?: number } = {},
): NormalizedBin[] {
  const futureGuardMs = (options.futureGuardSec ?? DEFAULT_FUTURE_GUARD_SEC) * 1000;
  const result: NormalizedBin[] = [];

  let prevRawEndMs: number | null = null;
  let prevBinEndTs: number | null = null;

  for (let i = 0; i < bins.length; i++) {
    const bin = bins[i];
    let absEndMs: number;
    let rawEndMs: number;

    if (bin.end_ts !== undefined) {
      absEndMs = bin.end_ts * 1000;
      rawEndMs = absEndMs;
    } else if (bin.end_ms !== undefined) {
      absEndMs = recvEpochMs - (nowMs - bin.end_ms);
      rawEndMs = bin.end_ms;
    } else {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        `bins[${i}] must provide either end_ms or end_ts`,
      );
    }

    if (absEndMs > recvEpochMs + futureGuardMs) {
      throw new DomainError(
        'VALIDATION_ERROR',
        422,
        `bins[${i}] timestamp is too far in the future`,
      );
    }

    let binEndTs = Math.round(absEndMs / 60000) * 60;

    if (
      prevRawEndMs !== null &&
      prevBinEndTs !== null &&
      rawEndMs - prevRawEndMs >= 55000 &&
      binEndTs === prevBinEndTs
    ) {
      binEndTs = prevBinEndTs + 60;
    }

    result.push({
      deviceId,
      binEndTs,
      rev: bin.rev,
      minDtMs: bin.min_dt_ms,
    });

    prevRawEndMs = rawEndMs;
    prevBinEndTs = binEndTs;
  }

  return result;
}
