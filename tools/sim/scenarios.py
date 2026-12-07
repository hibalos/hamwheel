"""Deterministic scenario runner combining behavior model, faults, aggregation, and golden rollups."""

from __future__ import annotations

import random
import statistics
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from .aggregator import BinRecord, DEBOUNCE_MS, PulseAggregator
from .faults import (
    UploadBatch,
    build_upload_plan,
    inject_bounce_pulses,
    inject_chatter_spike,
    inject_hesitation_pulses,
)
from .golden import compute_expected_summaries, logical_day_window
from .model import ACTIVITY_PROFILES, generate_day_pulses

SCENARIOS: tuple[str, ...] = ("normal", "low_activity", "spike", "offline", "noisy")


@dataclass(frozen=True, slots=True)
class SimulationConfig:
    """Configuration for a deterministic hamwheel simulation run."""

    scenario: str = "normal"
    days: int = 7
    seed: int = 42
    device_id: str = "sim-01"
    fw_version: str = "0.1.0-sim"
    start_date: date = field(default_factory=lambda: date(2026, 12, 1))
    tz: str = "UTC"
    day_cutoff_hour: int = 0
    profile: str = "all_day"
    wheel_diameter_mm: float = 210.0
    track_diameter_mm: float = 195.0
    batch_size: int = 60
    fast: bool = False
    debounce_ms: int = DEBOUNCE_MS

    def validate(self) -> None:
        if self.scenario not in SCENARIOS:
            raise ValueError(
                f"Unknown scenario {self.scenario!r}; expected one of {', '.join(SCENARIOS)}"
            )
        if not 1 <= self.days <= 90:
            raise ValueError(f"days must be in 1..90, got {self.days}")
        if not 1 <= self.batch_size <= 120:
            raise ValueError(f"batch_size must be in 1..120, got {self.batch_size}")
        if self.profile not in ACTIVITY_PROFILES:
            raise ValueError(
                f"Unknown profile {self.profile!r}; expected one of {', '.join(ACTIVITY_PROFILES)}"
            )
        if not 0 <= self.day_cutoff_hour <= 23:
            raise ValueError(f"day_cutoff_hour must be in 0..23, got {self.day_cutoff_hour}")
        if self.track_diameter_mm <= 0.0:
            raise ValueError("track_diameter_mm must be > 0")
        if self.wheel_diameter_mm <= 0.0:
            raise ValueError("wheel_diameter_mm must be > 0")


@dataclass(frozen=True, slots=True)
class SimulationResult:
    """Complete output of a deterministic simulation run."""

    config: SimulationConfig
    base_ts: int
    total_duration_ms: int
    raw_pulses_ms: tuple[int, ...]
    bins: tuple[BinRecord, ...]
    upload_batches: tuple[UploadBatch, ...]
    expected_days: list[dict[str, Any]]
    accepted_pulses: int
    debounced_pulses: int
    duplicate_bins_sent: int
    max_upload_gap_minutes: int

    def to_expected_document(self) -> dict[str, Any]:
        """Serialize expected summary and metadata for --dump-expected or golden fixtures."""
        return {
            "schema_version": 1,
            "scenario": self.config.scenario,
            "seed": self.config.seed,
            "device_id": self.config.device_id,
            "days": self.config.days,
            "start_date": self.config.start_date.isoformat(),
            "timezone": self.config.tz,
            "day_cutoff_hour": self.config.day_cutoff_hour,
            "profile": self.config.profile,
            "wheel_diameter_mm": self.config.wheel_diameter_mm,
            "track_diameter_mm": self.config.track_diameter_mm,
            "expected_days": self.expected_days,
            "metadata": {
                "total_bins": len(self.bins),
                "total_raw_pulses": len(self.raw_pulses_ms),
                "accepted_pulses": self.accepted_pulses,
                "debounced_pulses_dropped": self.debounced_pulses,
                "upload_batches": len(self.upload_batches),
                "duplicate_bins_sent": self.duplicate_bins_sent,
                "max_upload_gap_minutes": self.max_upload_gap_minutes,
            },
        }


def run_simulation(config: SimulationConfig) -> SimulationResult:
    """Run a deterministic simulation and compute expected golden summaries."""
    config.validate()
    rng = random.Random(config.seed)

    first_start, _ = logical_day_window(
        config.start_date, tz_name=config.tz, day_cutoff_hour=config.day_cutoff_hour
    )
    base_ts = int(first_start.timestamp())

    all_raw_pulses: list[int] = []
    prior_day_revs: list[int] = []
    total_duration_ms = 0

    for day_idx in range(config.days):
        day_obj = config.start_date + timedelta(days=day_idx)
        win_start, win_end = logical_day_window(
            day_obj, tz_name=config.tz, day_cutoff_hour=config.day_cutoff_hour
        )
        day_start_ms = (int(win_start.timestamp()) - base_ts) * 1000
        day_duration_ms = (int(win_end.timestamp()) - int(win_start.timestamp())) * 1000
        total_duration_ms = max(total_duration_ms, day_start_ms + day_duration_ms)

        is_final_day = day_idx == config.days - 1

        if config.scenario == "low_activity" and is_final_day:
            day_pulses = generate_day_pulses(
                day_start_ms=day_start_ms,
                day_duration_ms=day_duration_ms,
                rng=rng,
                activity_scale=0.18,
                day_cutoff_hour=config.day_cutoff_hour,
                profile=config.profile,
            )
            if prior_day_revs:
                median_rev = statistics.median(prior_day_revs[-7:])
                target_rev = max(120, int(round(0.18 * median_rev)))
                if len(day_pulses) > int(target_rev * 1.25):
                    day_pulses = day_pulses[:target_rev]
        else:
            day_pulses = generate_day_pulses(
                day_start_ms=day_start_ms,
                day_duration_ms=day_duration_ms,
                rng=rng,
                activity_scale=1.0,
                day_cutoff_hour=config.day_cutoff_hour,
                profile=config.profile,
            )

        if config.scenario == "spike" and is_final_day:
            baseline_rev = (
                statistics.median(prior_day_revs[-7:])
                if prior_day_revs
                else float(max(len(day_pulses), 5000))
            )
            target_total = int(round(3.80 * baseline_rev))
            extra_revs = max(1000, target_total - len(day_pulses))
            day_pulses = inject_chatter_spike(
                day_pulses,
                day_start_ms=day_start_ms,
                day_duration_ms=day_duration_ms,
                target_extra_revs=extra_revs,
                rng=rng,
            )

        if config.scenario == "noisy":
            day_pulses = inject_hesitation_pulses(day_pulses, rng, rate=0.015)

        # Record clean baseline revs before noisy bounce inflation.
        prior_day_revs.append(len(day_pulses))

        if config.scenario == "noisy":
            day_pulses = inject_bounce_pulses(day_pulses, rng, rate=0.35, min_dt_ms=1, max_dt_ms=12)

        all_raw_pulses.extend(day_pulses)

    all_raw_pulses.sort()

    aggregator = PulseAggregator(base_ts=base_ts, debounce_ms=config.debounce_ms)
    bins = aggregator.aggregate_stream(all_raw_pulses, total_duration_ms=total_duration_ms)

    upload_batches, max_gap_min = build_upload_plan(
        bins,
        batch_size=config.batch_size,
        offline_outage=(config.scenario == "offline"),
        outage_minutes=180,
    )
    duplicate_bins_sent = sum(len(b.bins) for b in upload_batches if b.is_duplicate_retry)

    offline_gaps_by_day: dict[str, int] = {}
    if max_gap_min > 0:
        final_day_str = (config.start_date + timedelta(days=config.days - 1)).isoformat()
        offline_gaps_by_day[final_day_str] = max_gap_min

    # Compute expected summaries from all bins sent (including duplicates) to prove
    # deduplication parity with ON CONFLICT DO NOTHING.
    transmitted_bins: list[BinRecord] = []
    for batch in upload_batches:
        transmitted_bins.extend(batch.bins)

    expected_days = compute_expected_summaries(
        transmitted_bins,
        device_id=config.device_id,
        start_date=config.start_date,
        days=config.days,
        track_diameter_mm=config.track_diameter_mm,
        tz_name=config.tz,
        day_cutoff_hour=config.day_cutoff_hour,
        offline_gaps_by_day=offline_gaps_by_day,
    )

    return SimulationResult(
        config=config,
        base_ts=base_ts,
        total_duration_ms=total_duration_ms,
        raw_pulses_ms=tuple(all_raw_pulses),
        bins=tuple(bins),
        upload_batches=tuple(upload_batches),
        expected_days=expected_days,
        accepted_pulses=aggregator.accepted_pulses,
        debounced_pulses=aggregator.debounced_pulses,
        duplicate_bins_sent=duplicate_bins_sent,
        max_upload_gap_minutes=max_gap_min,
    )
