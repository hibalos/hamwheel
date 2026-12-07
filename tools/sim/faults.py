"""Fault injection presets for bounce noise, hesitation, chatter spikes, and offline replay."""

from __future__ import annotations

import random
from dataclasses import dataclass

from .aggregator import BinRecord, DEBOUNCE_MS


@dataclass(frozen=True, slots=True)
class UploadBatch:
    """One POST /api/v1/bins batch in a transport plan."""

    seq: int
    now_ms: int
    bins: tuple[BinRecord, ...]
    is_duplicate_retry: bool = False
    gap_before_minutes: int = 0


def inject_bounce_pulses(
    pulses_ms: list[int],
    rng: random.Random,
    *,
    rate: float = 0.35,
    min_dt_ms: int = 1,
    max_dt_ms: int = 12,
) -> list[int]:
    """Inject mechanical contact-bounce pulses (1-12 ms) filtered by 15 ms debounce.

    Every injected bounce falls strictly within `[min_dt_ms, max_dt_ms]` after a
    real pulse (and strictly `< DEBOUNCE_MS`), so an exact `DEBOUNCE_MS = 15`
    aggregator drops 100% of them.
    """
    if max_dt_ms >= DEBOUNCE_MS:
        raise ValueError(f"max_dt_ms ({max_dt_ms}) must be < DEBOUNCE_MS ({DEBOUNCE_MS})")
    if not pulses_ms:
        return []

    out: list[int] = []
    n = len(pulses_ms)
    for idx, t_ms in enumerate(pulses_ms):
        out.append(t_ms)
        if rng.random() >= rate:
            continue
        next_t = pulses_ms[idx + 1] if idx + 1 < n else None
        bounce_count = 1 if rng.random() < 0.7 else 2
        first_dt = rng.randint(min_dt_ms, min(max_dt_ms, 7) if bounce_count == 2 else max_dt_ms)
        candidates = [t_ms + first_dt]
        if bounce_count == 2 and first_dt < max_dt_ms:
            second_dt = rng.randint(first_dt + 1, max_dt_ms)
            candidates.append(t_ms + second_dt)
        for cand in candidates:
            if next_t is None or cand < next_t:
                out.append(cand)

    out.sort()
    return out


def inject_hesitation_pulses(
    pulses_ms: list[int],
    rng: random.Random,
    *,
    rate: float = 0.015,
    min_gap_ms: int = 900,
) -> list[int]:
    """Inject occasional wheel-hesitation pulses (magnet rocking near sensor)."""
    if len(pulses_ms) < 2:
        return list(pulses_ms)

    out: list[int] = []
    n = len(pulses_ms)
    for idx, t_ms in enumerate(pulses_ms):
        out.append(t_ms)
        if idx + 1 >= n:
            continue
        gap = pulses_ms[idx + 1] - t_ms
        if gap >= min_gap_ms and rng.random() < rate:
            offset = rng.randint(220, min(480, gap - 220))
            out.append(t_ms + offset)

    out.sort()
    return out


def inject_chatter_spike(
    pulses_ms: list[int],
    *,
    day_start_ms: int,
    day_duration_ms: int,
    target_extra_revs: int,
    rng: random.Random,
) -> list[int]:
    """Inject sensor chatter bursts (25-40 ms spacing) that pass debounce.

    Chatter pulses pass the 15 ms debounce filter (inflating total_rev and
    distance_m to trigger `high_spike`), while their implausible speed
    (> 5.0 m/s) is filtered out by `MAX_PLAUSIBLE_SPEED_MPS`.
    """
    if target_extra_revs <= 0:
        return list(pulses_ms)

    burst_count = 4
    per_burst = target_extra_revs // burst_count
    remainder = target_extra_revs % burst_count

    extra: list[int] = []
    # Place chatter bursts in late-evening / midnight windows without colliding
    # closely with existing pulse boundaries.
    existing_set = set(pulses_ms)
    for b_idx in range(burst_count):
        count = per_burst + (1 if b_idx < remainder else 0)
        if count <= 0:
            continue
        anchor_offset_ms = int((9.0 + b_idx * 2.2) * 3_600_000) + rng.randint(0, 900_000)
        t_ms = day_start_ms + min(anchor_offset_ms, day_duration_ms - 600_000)
        for _ in range(count):
            while t_ms in existing_set:
                t_ms += 1
            extra.append(t_ms)
            existing_set.add(t_ms)
            t_ms += rng.randint(25, 40)

    merged = list(pulses_ms) + extra
    merged.sort()
    return merged


def build_upload_plan(
    bins: list[BinRecord],
    *,
    batch_size: int,
    offline_outage: bool = False,
    outage_start_index: int | None = None,
    outage_minutes: int = 180,
) -> tuple[list[UploadBatch], int]:
    """Build a deterministic sequence of UploadBatch objects.

    When `offline_outage=True`, buffers `outage_minutes` (default 180 = 3h) of
    bins and replays them as `120` bins + a duplicate `120`-bin retry + `60`
    bins (matching `spec-cad-sim-qa.md`), returning `(batches, max_gap_min)`.
    """
    if not 1 <= batch_size <= 120:
        raise ValueError(f"batch_size must be in 1..120, got {batch_size}")
    if not bins:
        return [], 0

    batches: list[UploadBatch] = []

    def _append_chunked(slice_bins: list[BinRecord]) -> None:
        for i in range(0, len(slice_bins), batch_size):
            chunk = tuple(slice_bins[i : i + batch_size])
            batches.append(
                UploadBatch(
                    seq=chunk[-1].seq,
                    now_ms=chunk[-1].end_ms,
                    bins=chunk,
                    is_duplicate_retry=False,
                    gap_before_minutes=0,
                )
            )

    if not offline_outage or len(bins) < outage_minutes:
        _append_chunked(bins)
        return batches, 0

    if outage_start_index is None:
        # Place the 3-hour outage inside the final logical day (around evening/midnight).
        final_day_start = max(0, len(bins) - 1440)
        outage_start_index = min(final_day_start + 600, len(bins) - outage_minutes)

    pre = bins[:outage_start_index]
    buffered = bins[outage_start_index : outage_start_index + outage_minutes]
    post = bins[outage_start_index + outage_minutes :]

    _append_chunked(pre)

    # Reconnect after `outage_minutes` pause: replay in 120 + duplicate retry + 60.
    replay_now_ms = buffered[-1].end_ms
    first_chunk = tuple(buffered[:120])
    second_chunk = tuple(buffered[120:])

    batches.append(
        UploadBatch(
            seq=first_chunk[-1].seq,
            now_ms=replay_now_ms,
            bins=first_chunk,
            is_duplicate_retry=False,
            gap_before_minutes=outage_minutes,
        )
    )
    # Simulated network timeout/ACK-loss retry with fresh now_ms (+5s) and duplicate seq.
    batches.append(
        UploadBatch(
            seq=first_chunk[-1].seq,
            now_ms=replay_now_ms + 5_000,
            bins=first_chunk,
            is_duplicate_retry=True,
            gap_before_minutes=0,
        )
    )
    if second_chunk:
        batches.append(
            UploadBatch(
                seq=second_chunk[-1].seq,
                now_ms=replay_now_ms + 6_000,
                bins=second_chunk,
                is_duplicate_retry=False,
                gap_before_minutes=0,
            )
        )

    _append_chunked(post)
    return batches, outage_minutes
