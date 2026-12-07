import {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_MAX_BINS_PER_REQUEST,
  DEFAULT_MAX_PAYLOAD_BYTES,
  DEFAULT_MAX_PULSES_PER_REQUEST,
  DomainError,
  type BinInput,
  type BinsIngestRequest,
  type NormalizedBin,
  type PulseInput,
} from './types.js';

const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID_RE.test(value);
}

export function validatePayloadSize(
  byteLength: number,
  maxBytes: number = DEFAULT_MAX_PAYLOAD_BYTES,
): void {
  if (byteLength > maxBytes) {
    throw new DomainError(
      'PAYLOAD_TOO_LARGE',
      413,
      `Payload exceeds ${maxBytes} bytes limit`,
    );
  }
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function validateBinsPayload(
  raw: unknown,
  options: { maxBins?: number } = {},
): BinsIngestRequest {
  const maxBins = options.maxBins ?? DEFAULT_MAX_BINS_PER_REQUEST;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('VALIDATION_ERROR', 400, 'Request body must be a JSON object');
  }

  const obj = raw as Record<string, unknown>;

  if (obj.v !== 1) {
    throw new DomainError('VALIDATION_ERROR', 400, 'Unsupported protocol version; expected v=1');
  }

  if (!isValidDeviceId(obj.device_id)) {
    throw new DomainError(
      'VALIDATION_ERROR',
      400,
      'device_id must be 1..64 safe characters (a-z, A-Z, 0-9, ., _, -)',
    );
  }

  if (obj.fw !== undefined && (typeof obj.fw !== 'string' || obj.fw.length > 64)) {
    throw new DomainError('VALIDATION_ERROR', 400, 'fw must be a string up to 64 characters');
  }

  if (!isNonNegativeSafeInt(obj.seq)) {
    throw new DomainError('VALIDATION_ERROR', 400, 'seq must be a non-negative integer');
  }

  if (!isNonNegativeSafeInt(obj.now_ms)) {
    throw new DomainError('VALIDATION_ERROR', 400, 'now_ms must be a non-negative integer');
  }

  if (!Array.isArray(obj.bins) || obj.bins.length < 1 || obj.bins.length > maxBins) {
    throw new DomainError(
      'VALIDATION_ERROR',
      422,
      `bins must have 1..${maxBins} items`,
    );
  }

  const normalizedBins: BinInput[] = [];
  for (let i = 0; i < obj.bins.length; i++) {
    const item = obj.bins[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainError('VALIDATION_ERROR', 422, `bins[${i}] must be an object`);
    }
    const b = item as Record<string, unknown>;

    const hasEndMs = b.end_ms !== undefined;
    const hasEndTs = b.end_ts !== undefined;
    if (!hasEndMs && !hasEndTs) {
      throw new DomainError(
        'VALIDATION_ERROR',
        422,
        `bins[${i}] must include end_ms or end_ts`,
      );
    }

    let endMs: number | undefined;
    if (hasEndMs) {
      if (!isNonNegativeSafeInt(b.end_ms) || b.end_ms > obj.now_ms) {
        throw new DomainError(
          'VALIDATION_ERROR',
          422,
          `bins[${i}].end_ms must satisfy 0 <= end_ms <= now_ms`,
        );
      }
      endMs = b.end_ms;
    }

    let endTs: number | undefined;
    if (hasEndTs) {
      if (!isNonNegativeSafeInt(b.end_ts) || b.end_ts <= 0) {
        throw new DomainError(
          'VALIDATION_ERROR',
          422,
          `bins[${i}].end_ts must be a positive integer epoch in seconds`,
        );
      }
      endTs = b.end_ts;
    }

    if (!isNonNegativeSafeInt(b.rev)) {
      throw new DomainError('VALIDATION_ERROR', 422, `bins[${i}].rev must be a non-negative integer`);
    }

    const rawMinDt = b.min_dt_ms === undefined ? null : b.min_dt_ms;
    if (rawMinDt !== null) {
      if (
        typeof rawMinDt !== 'number' ||
        !Number.isInteger(rawMinDt) ||
        rawMinDt < 1 ||
        rawMinDt > 60000
      ) {
        throw new DomainError(
          'VALIDATION_ERROR',
          422,
          `bins[${i}].min_dt_ms must be null or an integer in 1..60000`,
        );
      }
      if (b.rev === 0) {
        throw new DomainError(
          'VALIDATION_ERROR',
          422,
          `bins[${i}].min_dt_ms must be null when rev is 0`,
        );
      }
    }

    normalizedBins.push({
      end_ms: endMs,
      end_ts: endTs,
      rev: b.rev,
      min_dt_ms: rawMinDt,
    });
  }

  return {
    v: 1,
    device_id: obj.device_id,
    fw: obj.fw as string | undefined,
    seq: obj.seq,
    now_ms: obj.now_ms,
    bins: normalizedBins,
  };
}

export interface FoldedPulsesResult {
  binsByDevice: Map<string, NormalizedBin[]>;
  pulsesProcessed: number;
  pulsesDebounced: number;
}

function parsePulseTimestampMs(raw: unknown, index: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed) && parsed > 0) {
      return parsed;
    }
  }
  throw new DomainError(
    'VALIDATION_ERROR',
    422,
    `pulses[${index}].t must be a valid ISO-8601 timestamp or positive epoch ms`,
  );
}

export function validatePulsesPayload(
  raw: unknown,
  options: { maxPulses?: number } = {},
): PulseInput[] {
  const maxPulses = options.maxPulses ?? DEFAULT_MAX_PULSES_PER_REQUEST;
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as Record<string, unknown>).pulses)
      ? ((raw as Record<string, unknown>).pulses as unknown[])
      : null;

  if (!list || list.length < 1 || list.length > maxPulses) {
    throw new DomainError(
      'VALIDATION_ERROR',
      422,
      `pulses must be an array with 1..${maxPulses} items`,
    );
  }

  const pulses: PulseInput[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new DomainError('VALIDATION_ERROR', 422, `pulses[${i}] must be an object`);
    }
    const p = item as Record<string, unknown>;
    if (!isValidDeviceId(p.device_id)) {
      throw new DomainError('VALIDATION_ERROR', 422, `pulses[${i}].device_id is invalid`);
    }
    const tsMs = parsePulseTimestampMs(p.t, i);
    pulses.push({ device_id: p.device_id, t: tsMs });
  }

  return pulses;
}

/**
 * Applies debounce (default 15 ms) per device and folds raw pulse timestamps
 * into 1-minute UTC bins (`binEndTs = (floor(t_ms / 60000) + 1) * 60`).
 */
export function foldPulsesToBins(
  pulses: PulseInput[],
  options: { debounceMs?: number; recvEpochMs?: number; futureGuardSec?: number } = {},
): FoldedPulsesResult {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const futureLimitMs =
    options.recvEpochMs !== undefined
      ? options.recvEpochMs + (options.futureGuardSec ?? 60) * 1000
      : null;

  const grouped = new Map<string, number[]>();
  for (let i = 0; i < pulses.length; i++) {
    const p = pulses[i];
    const tsMs = typeof p.t === 'number' ? p.t : parsePulseTimestampMs(p.t, i);
    if (futureLimitMs !== null && tsMs > futureLimitMs) {
      throw new DomainError(
        'VALIDATION_ERROR',
        422,
        `pulses[${i}] timestamp is too far in the future`,
      );
    }
    let arr = grouped.get(p.device_id);
    if (!arr) {
      arr = [];
      grouped.set(p.device_id, arr);
    }
    arr.push(tsMs);
  }

  const binsByDevice = new Map<string, NormalizedBin[]>();
  let pulsesProcessed = 0;
  let pulsesDebounced = 0;

  for (const [deviceId, timestamps] of grouped.entries()) {
    timestamps.sort((a, b) => a - b);
    const binMap = new Map<number, { rev: number; minDtMs: number | null }>();
    let lastAcceptedMs: number | null = null;

    for (const tsMs of timestamps) {
      if (lastAcceptedMs !== null) {
        const dt = tsMs - lastAcceptedMs;
        if (dt < debounceMs) {
          pulsesDebounced++;
          continue;
        }
      }

      const dt = lastAcceptedMs !== null ? tsMs - lastAcceptedMs : null;
      lastAcceptedMs = tsMs;
      pulsesProcessed++;

      const binEndTs = (Math.floor(tsMs / 60000) + 1) * 60;
      let entry = binMap.get(binEndTs);
      if (!entry) {
        entry = { rev: 0, minDtMs: null };
        binMap.set(binEndTs, entry);
      }
      entry.rev += 1;
      if (dt !== null && dt >= 1 && dt <= 60000) {
        entry.minDtMs = entry.minDtMs === null ? dt : Math.min(entry.minDtMs, dt);
      }
    }

    const bins = Array.from(binMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([binEndTs, v]) => ({
        deviceId,
        binEndTs,
        rev: v.rev,
        minDtMs: v.minDtMs,
      }));
    binsByDevice.set(deviceId, bins);
  }

  return { binsByDevice, pulsesProcessed, pulsesDebounced };
}
