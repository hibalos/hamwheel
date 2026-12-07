"""Pulse debouncing and 60-second binning matching firmware/pulsecore exactly."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

DEBOUNCE_MS: int = 15
BIN_MS: int = 60_000
IDLE_TIMEOUT_MS: int = 60_000


@dataclass(frozen=True, slots=True)
class BinRecord:
    """One finalized 60-second telemetry bin covering [end_ms - 60000, end_ms)."""

    seq: int
    end_ms: int
    end_ts: int
    rev: int
    min_dt_ms: int | None

    def to_api_dict(self, include_end_ts: bool = True) -> dict[str, int | None]:
        """Serialize bin for POST /api/v1/bins."""
        payload: dict[str, int | None] = {
            "end_ms": self.end_ms,
            "rev": self.rev,
            "min_dt_ms": self.min_dt_ms,
        }
        if include_end_ts:
            payload["end_ts"] = self.end_ts
        return payload

    def to_jsonl_dict(self) -> dict[str, int | None]:
        """Serialize bin for deterministic JSONL dumps."""
        return {
            "end_ms": self.end_ms,
            "end_ts": self.end_ts,
            "min_dt_ms": self.min_dt_ms,
            "rev": self.rev,
            "seq": self.seq,
        }


class PulseAggregator:
    """Hardware-free pulse debouncer and 1-minute bin aggregator.

    Matches `firmware/pulsecore/` rules:
    - Falling-edge debounce: rejects pulses with `dt < DEBOUNCE_MS` (15 ms)
      measured from the last accepted pulse timestamp.
    - Half-open 60-second bins: `[k * 60000, (k + 1) * 60000)` emitting
      `end_ms = (k + 1) * 60000`.
    - `min_dt_ms`: `None` when `rev == 0`, for the first accepted pulse after
      boot, or for an isolated pulse after `> 60000 ms` idle; otherwise the
      shortest valid `dt` (`15..60000 ms`), including across minute boundaries.
    """

    def __init__(
        self,
        *,
        base_ts: int = 0,
        debounce_ms: int = DEBOUNCE_MS,
        bin_ms: int = BIN_MS,
        idle_timeout_ms: int = IDLE_TIMEOUT_MS,
    ) -> None:
        if debounce_ms < 0:
            raise ValueError("debounce_ms must be >= 0")
        if bin_ms <= 0:
            raise ValueError("bin_ms must be > 0")
        self.base_ts = base_ts
        self.debounce_ms = debounce_ms
        self.bin_ms = bin_ms
        self.idle_timeout_ms = idle_timeout_ms

        self._has_last_accepted = False
        self._last_accepted_ms = 0
        self._current_bin_idx = 0
        self._current_rev = 0
        self._current_min_dt_ms: int | None = None
        self._seq = 0

        self.accepted_pulses = 0
        self.debounced_pulses = 0

    def advance_to(self, now_ms: int) -> list[BinRecord]:
        """Finalize and emit all completed 60-second bins with end_ms <= now_ms."""
        emitted: list[BinRecord] = []
        while (self._current_bin_idx + 1) * self.bin_ms <= now_ms:
            self._seq += 1
            end_ms = (self._current_bin_idx + 1) * self.bin_ms
            end_ts = self.base_ts + (end_ms // 1000)
            emitted.append(
                BinRecord(
                    seq=self._seq,
                    end_ms=end_ms,
                    end_ts=end_ts,
                    rev=self._current_rev,
                    min_dt_ms=self._current_min_dt_ms,
                )
            )
            self._current_rev = 0
            self._current_min_dt_ms = None
            self._current_bin_idx += 1
        return emitted

    def on_pulse(self, t_ms: int) -> list[BinRecord]:
        """Ingest one pulse timestamp (in monotonic ms >= 0) and emit completed bins."""
        if t_ms < 0:
            raise ValueError(f"Pulse timestamp must be >= 0, got {t_ms}")

        emitted = self.advance_to(t_ms)

        if self._has_last_accepted:
            if t_ms < self._last_accepted_ms:
                raise ValueError(
                    f"Pulse timestamps must be non-decreasing: {t_ms} < {self._last_accepted_ms}"
                )
            dt = t_ms - self._last_accepted_ms
            if dt < self.debounce_ms:
                self.debounced_pulses += 1
                return emitted
            self._current_rev += 1
            if dt <= self.idle_timeout_ms:
                if self._current_min_dt_ms is None or dt < self._current_min_dt_ms:
                    self._current_min_dt_ms = dt
        else:
            self._current_rev += 1

        self._has_last_accepted = True
        self._last_accepted_ms = t_ms
        self.accepted_pulses += 1
        return emitted

    def aggregate_stream(
        self,
        pulses_ms: Iterable[int],
        *,
        total_duration_ms: int,
    ) -> list[BinRecord]:
        """Process a chronological pulse stream and flush up to total_duration_ms."""
        bins: list[BinRecord] = []
        for t_ms in pulses_ms:
            if t_ms >= total_duration_ms:
                break
            bins.extend(self.on_pulse(t_ms))
        bins.extend(self.advance_to(total_duration_ms))
        return bins
