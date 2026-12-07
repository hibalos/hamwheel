"""Deterministic small-pet exercise wheel behavior model (all-day and nocturnal profiles)."""

from __future__ import annotations

import math
import random
from dataclasses import dataclass

DAY_MS: int = 24 * 60 * 60 * 1000


@dataclass(frozen=True, slots=True)
class SessionSpec:
    """Parameters describing a single wheel-running session within a logical day."""

    start_ms: int
    duration_ms: int
    base_rps: float
    peak_rps: float


@dataclass(frozen=True, slots=True)
class ClusterWindow:
    """Time window (hours from logical day cutoff) for clustered running sessions."""

    name: str
    start_hour_offset: float
    end_hour_offset: float
    min_sessions: int
    max_sessions: int
    min_duration_min: float
    max_duration_min: float
    min_rps: float
    max_rps: float


ACTIVITY_PROFILES: tuple[str, ...] = ("all_day", "nocturnal")

# All-day profile (default): spreads sessions across the entire 24-hour clock (00:00-24:00).
# start_hour_offset / end_hour_offset are local clock hours in [0, 24).
ALL_DAY_CLUSTERS: tuple[ClusterWindow, ...] = (
    ClusterWindow(
        name="late_night",
        start_hour_offset=0.5,
        end_hour_offset=4.5,
        min_sessions=2,
        max_sessions=2,
        min_duration_min=4.0,
        max_duration_min=9.0,
        min_rps=0.90,
        max_rps=2.05,
    ),
    ClusterWindow(
        name="morning",
        start_hour_offset=6.0,
        end_hour_offset=10.5,
        min_sessions=2,
        max_sessions=3,
        min_duration_min=4.0,
        max_duration_min=10.0,
        min_rps=0.95,
        max_rps=2.15,
    ),
    ClusterWindow(
        name="midday",
        start_hour_offset=11.5,
        end_hour_offset=16.0,
        min_sessions=2,
        max_sessions=3,
        min_duration_min=3.5,
        max_duration_min=9.0,
        min_rps=0.85,
        max_rps=2.00,
    ),
    ClusterWindow(
        name="evening",
        start_hour_offset=17.0,
        end_hour_offset=21.0,
        min_sessions=2,
        max_sessions=3,
        min_duration_min=4.5,
        max_duration_min=11.0,
        min_rps=1.00,
        max_rps=2.30,
    ),
    ClusterWindow(
        name="late_evening",
        start_hour_offset=21.5,
        end_hour_offset=23.6,
        min_sessions=1,
        max_sessions=2,
        min_duration_min=4.0,
        max_duration_min=8.5,
        min_rps=0.90,
        max_rps=2.10,
    ),
)

# Nocturnal profile (optional): concentrates activity between 19:30 and 06:30 local clock time.
NOCTURNAL_CLUSTERS: tuple[ClusterWindow, ...] = (
    ClusterWindow(
        name="afternoon_stir",
        start_hour_offset=13.0,
        end_hour_offset=18.0,
        min_sessions=0,
        max_sessions=2,
        min_duration_min=1.0,
        max_duration_min=2.5,
        min_rps=0.45,
        max_rps=0.95,
    ),
    ClusterWindow(
        name="evening",
        start_hour_offset=19.5,
        end_hour_offset=23.0,
        min_sessions=2,
        max_sessions=3,
        min_duration_min=3.0,
        max_duration_min=11.0,
        min_rps=0.85,
        max_rps=2.10,
    ),
    ClusterWindow(
        name="midnight_peak",
        start_hour_offset=23.5,
        end_hour_offset=27.5,  # 23:30 .. 03:30 next morning (wrapped mod 24)
        min_sessions=3,
        max_sessions=4,
        min_duration_min=4.0,
        max_duration_min=14.0,
        min_rps=1.00,
        max_rps=2.35,
    ),
    ClusterWindow(
        name="predawn",
        start_hour_offset=4.0,
        end_hour_offset=6.5,
        min_sessions=2,
        max_sessions=3,
        min_duration_min=2.5,
        max_duration_min=9.5,
        min_rps=0.75,
        max_rps=1.90,
    ),
    ClusterWindow(
        name="morning_quiet",
        start_hour_offset=7.0,
        end_hour_offset=11.0,
        min_sessions=0,
        max_sessions=1,
        min_duration_min=1.0,
        max_duration_min=2.0,
        min_rps=0.35,
        max_rps=0.85,
    ),
)

DEFAULT_CLUSTERS = ALL_DAY_CLUSTERS

MIN_SESSION_GAP_MS: int = 6 * 60 * 1000  # Keep sessions cleanly separated (>= 5 min gap).


def _generate_session_pulses(
    session: SessionSpec,
    day_end_ms: int,
    rng: random.Random,
) -> list[int]:
    """Generate realistic revolution timestamps for one running session."""
    pulses: list[int] = []
    t_ms = float(session.start_ms)
    end_ms = float(min(session.start_ms + session.duration_ms, day_end_ms - 1000))
    if end_ms <= t_ms:
        return pulses

    span_ms = end_ms - t_ms
    # Smooth speed envelope: warm-up -> cruise with bursts -> cool-down.
    while t_ms < end_ms:
        progress = (t_ms - session.start_ms) / span_ms
        # Raised sine envelope in [0.45, 1.0]
        envelope = 0.45 + 0.55 * math.sin(math.pi * max(0.0, min(1.0, progress)))
        # Occasional short sprint modulation
        sprint_boost = rng.uniform(0.88, 1.12)
        if rng.random() < 0.08:
            rps = min(2.5, session.peak_rps * rng.uniform(0.95, 1.05))
        else:
            rps = max(0.3, min(2.5, session.base_rps * envelope * sprint_boost))

        # Small natural hesitation pause (~2% chance per revolution)
        if rng.random() < 0.02:
            dt_ms = rng.uniform(1200.0, 3500.0)
        else:
            dt_ms = 1000.0 / rps
            dt_ms *= rng.uniform(0.92, 1.08)
            dt_ms = max(360.0, dt_ms)  # Cap natural running speed at ~2.78 rev/s

        pulses.append(int(round(t_ms)))
        t_ms += dt_ms

    return pulses


def generate_day_pulses(
    *,
    day_start_ms: int,
    day_duration_ms: int = DAY_MS,
    rng: random.Random,
    activity_scale: float = 1.0,
    day_cutoff_hour: int = 0,
    profile: str = "all_day",
) -> list[int]:
    """Generate deterministic pulse timestamps for one logical day.

    Supports 'all_day' (default, 24-hour spread) and 'nocturnal' profiles.
    Normal days (activity_scale ~ 1.0) produce ~4,000–7,000 revolutions,
    corresponding to ~2.5–4.3 km/day on a 195 mm running track.
    """
    if activity_scale <= 0.0:
        return []
    if profile not in ACTIVITY_PROFILES:
        raise ValueError(f"Unknown profile {profile!r}; expected one of {', '.join(ACTIVITY_PROFILES)}")

    clusters = ALL_DAY_CLUSTERS if profile == "all_day" else NOCTURNAL_CLUSTERS
    day_end_ms = day_start_ms + day_duration_ms

    # Natural day-to-day energy jitter (kept gentle so normal days never false-alert).
    daily_jitter = rng.uniform(0.88, 1.12)
    effective_scale = activity_scale * daily_jitter

    sessions: list[SessionSpec] = []

    if activity_scale < 0.35:
        # Low-activity day: 2-3 brief, slower sessions (~18% of normal).
        num_sessions = rng.randint(2, 3)
        anchors = (8.0, 14.5, 20.5) if profile == "all_day" else (21.5, 0.5, 3.5)
        for idx in range(num_sessions):
            clock_h = anchors[idx % len(anchors)] + rng.uniform(-0.6, 0.6)
            offset_h = (clock_h - day_cutoff_hour) % 24.0
            start_offset_ms = int(offset_h * 3_600_000)
            dur_min = rng.uniform(5.5, 9.0) * (activity_scale / 0.18)
            dur_ms = max(90_000, int(dur_min * 60_000))
            base_rps = rng.uniform(0.80, 1.20)
            peak_rps = min(1.55, base_rps * 1.25)
            sessions.append(
                SessionSpec(
                    start_ms=day_start_ms + start_offset_ms,
                    duration_ms=dur_ms,
                    base_rps=base_rps,
                    peak_rps=peak_rps,
                )
            )
    else:
        for cluster in clusters:
            count = rng.randint(cluster.min_sessions, cluster.max_sessions)
            if count == 0:
                continue
            window_span_h = cluster.end_hour_offset - cluster.start_hour_offset
            slot_h = window_span_h / count
            for i in range(count):
                slot_start_h = cluster.start_hour_offset + i * slot_h
                # Leave room inside the slot for session duration and gap.
                clock_h = slot_start_h + rng.uniform(0.05 * slot_h, 0.45 * slot_h)
                offset_h = (clock_h - day_cutoff_hour) % 24.0
                start_offset_ms = int(offset_h * 3_600_000)

                dur_min = rng.uniform(cluster.min_duration_min, cluster.max_duration_min)
                dur_min *= max(0.3, min(1.6, effective_scale))
                dur_ms = max(45_000, int(dur_min * 60_000))

                base_rps = rng.uniform(cluster.min_rps, cluster.max_rps)
                peak_rps = min(2.5, max(base_rps * 1.15, cluster.max_rps))
                sessions.append(
                    SessionSpec(
                        start_ms=day_start_ms + start_offset_ms,
                        duration_ms=dur_ms,
                        base_rps=base_rps,
                        peak_rps=peak_rps,
                    )
                )

    # Sort sessions and enforce clean separation so overlapping clusters don't collide.
    sessions.sort(key=lambda s: s.start_ms)
    spaced_sessions: list[SessionSpec] = []
    last_end_ms = day_start_ms
    for sess in sessions:
        start_ms = max(sess.start_ms, last_end_ms + MIN_SESSION_GAP_MS) if spaced_sessions else sess.start_ms
        if start_ms >= day_end_ms - 60_000:
            continue
        duration_ms = min(sess.duration_ms, day_end_ms - start_ms - 1000)
        if duration_ms < 30_000:
            continue
        spaced = SessionSpec(
            start_ms=start_ms,
            duration_ms=duration_ms,
            base_rps=sess.base_rps,
            peak_rps=sess.peak_rps,
        )
        spaced_sessions.append(spaced)
        last_end_ms = start_ms + duration_ms

    pulses: list[int] = []
    for sess in spaced_sessions:
        pulses.extend(_generate_session_pulses(sess, day_end_ms, rng))

    pulses.sort()
    return pulses
