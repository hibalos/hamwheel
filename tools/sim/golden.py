"""Expected daily summary and anomaly calculation matching spec-protocol-and-domain.md."""

from __future__ import annotations

import math
import statistics
from datetime import date, datetime, timedelta
from typing import Any, Iterable
from zoneinfo import ZoneInfo

from .aggregator import BinRecord

SESSION_GAP_MINUTES: int = 5
MAX_PLAUSIBLE_SPEED_MPS: float = 5.0
WARMUP_DAYS: int = 3
MIN_COVERAGE_BINS: int = 720
LOW_ACTIVITY_RATIO: float = 0.30
HIGH_SPIKE_RATIO: float = 3.00
HIGH_SPIKE_MIN_DISTANCE_M: float = 50.0
OFFLINE_THRESHOLD_MIN: int = 30
DISCLAIMER: str = "For observation only; not a veterinary diagnosis."


def js_round(value: float, decimals: int) -> float:
    """Half-up rounding matching JS `Math.round(value * 10**n) / 10**n` for non-negative values."""
    scale = 10**decimals
    return math.floor(value * scale + 0.5) / scale


def logical_day_window(
    day: date,
    *,
    tz_name: str = "UTC",
    day_cutoff_hour: int = 0,
) -> tuple[datetime, datetime]:
    """Return [window_start, window_end) datetimes for a logical day."""
    tz = ZoneInfo(tz_name)
    start = datetime(day.year, day.month, day.day, day_cutoff_hour, 0, 0, tzinfo=tz)
    next_day = day + timedelta(days=1)
    end = datetime(next_day.year, next_day.month, next_day.day, day_cutoff_hour, 0, 0, tzinfo=tz)
    return start, end


def compute_session_count(active_bin_end_ts: list[int]) -> int:
    """Count running sessions; start a new session when inactive gap >= 5 minutes."""
    if not active_bin_end_ts:
        return 0
    ordered = sorted(active_bin_end_ts)
    sessions = 1
    prev = ordered[0]
    for ts in ordered[1:]:
        inactive_minutes = (ts - prev) // 60 - 1
        if inactive_minutes >= SESSION_GAP_MINUTES:
            sessions += 1
        prev = ts
    return sessions


def compute_expected_summaries(
    bins: Iterable[BinRecord],
    *,
    device_id: str,
    start_date: date,
    days: int,
    track_diameter_mm: float = 195.0,
    tz_name: str = "UTC",
    day_cutoff_hour: int = 0,
    max_plausible_speed_mps: float = MAX_PLAUSIBLE_SPEED_MPS,
    offline_gaps_by_day: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """Compute expected daily summaries and anomaly alerts for `days` logical days.

    Deduplicates bins by `end_ts` (first occurrence wins, matching SQLite/D1
    `INSERT ... ON CONFLICT DO NOTHING`) and matches `app/core/aggregate.ts`
    + `app/core/service.ts` rounding and baseline rules.
    """
    tz = ZoneInfo(tz_name)
    circumference_m = math.pi * (track_diameter_mm / 1000.0)

    # Deduplicate by bin_end_ts (first wins, matching ON CONFLICT DO NOTHING).
    dedup_bins: dict[int, BinRecord] = {}
    for b in bins:
        if b.end_ts not in dedup_bins:
            dedup_bins[b.end_ts] = b

    sorted_bins = [dedup_bins[k] for k in sorted(dedup_bins)]
    offline_gaps = offline_gaps_by_day or {}

    # Track history of finalized days: (day_str, bin_count, rounded_distance_m).
    history: list[tuple[str, int, float]] = []
    summaries: list[dict[str, Any]] = []

    for offset in range(days):
        day_obj = start_date + timedelta(days=offset)
        day_str = day_obj.isoformat()
        window_start, window_end = logical_day_window(
            day_obj, tz_name=tz_name, day_cutoff_hour=day_cutoff_hour
        )
        start_ts = int(window_start.timestamp())
        end_ts = int(window_end.timestamp())

        # A 60-second bin covers [end_ts - 60, end_ts), so it belongs to
        # [start_ts, end_ts) iff start_ts < bin.end_ts <= end_ts.
        day_bins = [b for b in sorted_bins if start_ts < b.end_ts <= end_ts]
        bin_count = len(day_bins)

        total_rev = sum(b.rev for b in day_bins)
        raw_distance_m = total_rev * circumference_m
        distance_m = js_round(raw_distance_m, 2)

        active_bins = [b for b in day_bins if b.rev >= 1]
        active_minutes = len(active_bins)
        session_count = compute_session_count([b.end_ts for b in active_bins])

        # Max speed (only on active bins rev > 0, ignoring glitches > max_plausible_speed_mps).
        best_speed_mps: float | None = None
        for b in day_bins:
            if b.rev <= 0 or b.min_dt_ms is None or b.min_dt_ms <= 0 or b.min_dt_ms > 60_000:
                continue
            speed_mps = circumference_m * 1000.0 / b.min_dt_ms
            if speed_mps > max_plausible_speed_mps:
                continue
            if best_speed_mps is None or speed_mps > best_speed_mps:
                best_speed_mps = speed_mps

        # Match aggregate.ts (4-decimal stored maxSpeedMps) + service.ts (round2 formatting).
        stored_max_speed_mps = js_round(best_speed_mps, 4) if best_speed_mps is not None else None
        max_speed_mps = (
            js_round(stored_max_speed_mps, 2) if stored_max_speed_mps is not None else None
        )
        max_speed_kmh = (
            js_round(stored_max_speed_mps * 3.6, 2) if stored_max_speed_mps is not None else None
        )

        # Hourly heatmap (24 buckets starting from day_cutoff_hour).
        hourly_raw = [0.0] * 24
        for b in day_bins:
            if b.rev <= 0:
                continue
            bin_start_dt = datetime.fromtimestamp(b.end_ts - 60, tz=tz)
            bucket = (bin_start_dt.hour - day_cutoff_hour) % 24
            hourly_raw[bucket] += b.rev * circumference_m
        hourly_distance_m = [js_round(v, 2) for v in hourly_raw]

        # Comparisons against previous day and 7-day baseline median (using 2-decimal distance_m).
        vs_prev_day_pct: float | None = None
        if history:
            _, _, prev_dist = history[-1]
            if prev_dist > 0.0:
                vs_prev_day_pct = js_round((distance_m / prev_dist) * 100.0, 1)

        eligible_baseline = [
            dist for (_, b_cnt, dist) in history[-7:] if b_cnt >= MIN_COVERAGE_BINS
        ]
        raw_median_7d: float | None = None
        median_7d: float | None = None
        vs_median_7d_pct: float | None = None
        if len(eligible_baseline) >= WARMUP_DAYS:
            raw_median_7d = float(statistics.median(eligible_baseline))
            median_7d = js_round(raw_median_7d, 2)
            if raw_median_7d > 0.0:
                vs_median_7d_pct = js_round((distance_m / raw_median_7d) * 100.0, 1)

        # Explainable anomaly rules (spec-protocol-and-domain.md section 3.2 & anomaly.ts).
        alerts: list[str] = []
        if median_7d is not None and median_7d > 0.0:
            if bin_count >= MIN_COVERAGE_BINS and distance_m < LOW_ACTIVITY_RATIO * median_7d:
                alerts.append("low_activity")
            if (
                distance_m > HIGH_SPIKE_RATIO * median_7d
                and distance_m >= HIGH_SPIKE_MIN_DISTANCE_M
            ):
                alerts.append("high_spike")

        if offline_gaps.get(day_str, 0) >= OFFLINE_THRESHOLD_MIN:
            alerts.append("offline")

        summaries.append(
            {
                "device_id": device_id,
                "day": day_str,
                "timezone": tz_name,
                "window_start": window_start.isoformat(),
                "window_end": window_end.isoformat(),
                "bin_count": bin_count,
                "metrics": {
                    "total_rev": total_rev,
                    "distance_m": distance_m,
                    "active_minutes": active_minutes,
                    "session_count": session_count,
                    "max_speed_mps": max_speed_mps,
                    "max_speed_kmh": max_speed_kmh,
                    "vs_prev_day_pct": vs_prev_day_pct,
                    "vs_median_7d_pct": vs_median_7d_pct,
                },
                "hourly_distance_m": hourly_distance_m,
                "alerts": alerts,
                "summary_text": None,
                "disclaimer": DISCLAIMER,
            }
        )

        history.append((day_str, bin_count, distance_m))

    return summaries
