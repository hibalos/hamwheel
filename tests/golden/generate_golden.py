#!/usr/bin/env python3
"""Generate (or verify) deterministic golden summary fixtures in tests/golden/."""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path
from typing import Any, Sequence

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.sim.scenarios import SimulationConfig, run_simulation  # noqa: E402

GOLDEN_DIR = Path(__file__).resolve().parent

GOLDEN_PRESETS: tuple[tuple[str, SimulationConfig], ...] = (
    (
        "normal_seed42.json",
        SimulationConfig(
            scenario="normal",
            days=7,
            seed=42,
            device_id="sim-01",
            start_date=date(2026, 12, 1),
            tz="UTC",
            day_cutoff_hour=0,
            wheel_diameter_mm=210.0,
            track_diameter_mm=195.0,
            batch_size=60,
            fast=True,
        ),
    ),
    (
        "low_activity_seed102.json",
        SimulationConfig(
            scenario="low_activity",
            days=7,
            seed=102,
            device_id="sim-01",
            start_date=date(2026, 12, 1),
            tz="UTC",
            day_cutoff_hour=0,
            wheel_diameter_mm=210.0,
            track_diameter_mm=195.0,
            batch_size=60,
            fast=True,
        ),
    ),
    (
        "spike_seed203.json",
        SimulationConfig(
            scenario="spike",
            days=7,
            seed=203,
            device_id="sim-01",
            start_date=date(2026, 12, 1),
            tz="UTC",
            day_cutoff_hour=0,
            wheel_diameter_mm=210.0,
            track_diameter_mm=195.0,
            batch_size=60,
            fast=True,
        ),
    ),
    (
        "offline_seed304.json",
        SimulationConfig(
            scenario="offline",
            days=7,
            seed=304,
            device_id="sim-01",
            start_date=date(2026, 12, 1),
            tz="UTC",
            day_cutoff_hour=0,
            wheel_diameter_mm=210.0,
            track_diameter_mm=195.0,
            batch_size=60,
            fast=True,
        ),
    ),
    (
        "noisy_seed405.json",
        SimulationConfig(
            scenario="noisy",
            days=7,
            seed=405,
            device_id="sim-01",
            start_date=date(2026, 12, 1),
            tz="UTC",
            day_cutoff_hour=0,
            wheel_diameter_mm=210.0,
            track_diameter_mm=195.0,
            batch_size=60,
            fast=True,
        ),
    ),
)


def build_golden_document(config: SimulationConfig) -> dict[str, Any]:
    """Build a self-contained golden fixture document for Python and TS parity tests."""
    result = run_simulation(config)
    doc = result.to_expected_document()
    active_bins = [
        {"end_ts": b.end_ts, "min_dt_ms": b.min_dt_ms, "rev": b.rev}
        for b in result.bins
        if b.rev > 0
    ]
    doc["bin_range"] = {
        "first_end_ts": result.bins[0].end_ts if result.bins else None,
        "last_end_ts": result.bins[-1].end_ts if result.bins else None,
        "step_s": 60,
        "total_bins": len(result.bins),
    }
    doc["active_bins"] = active_bins
    return doc


def render_golden_json(config: SimulationConfig) -> str:
    return json.dumps(build_golden_document(config), indent=2, sort_keys=True) + "\n"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate or verify deterministic golden summary fixtures."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check that committed fixtures match freshly generated output without writing files",
    )
    args = parser.parse_args(argv)

    mismatches: list[str] = []
    for filename, config in GOLDEN_PRESETS:
        target = GOLDEN_DIR / filename
        rendered = render_golden_json(config)
        if args.check:
            if not target.is_file():
                mismatches.append(f"Missing golden fixture: {target}")
            elif target.read_text(encoding="utf-8") != rendered:
                mismatches.append(f"Golden fixture out of date: {target}")
        else:
            target.write_text(rendered, encoding="utf-8", newline="\n")
            sys.stdout.write(f"Wrote {target.relative_to(REPO_ROOT)} ({len(rendered)} bytes)\n")

    if mismatches:
        for msg in mismatches:
            sys.stderr.write(f"error: {msg}\n")
        return 1
    if args.check:
        sys.stdout.write(f"All {len(GOLDEN_PRESETS)} golden fixtures match.\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
