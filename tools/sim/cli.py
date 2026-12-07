"""Command-line interface for the hamwheel deterministic simulator."""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Sequence
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .model import ACTIVITY_PROFILES
from .scenarios import SCENARIOS, SimulationConfig, SimulationResult, run_simulation
from .transport import TransportStats, emit_serial_lines, send_bins, send_pulses


def _parse_date(value: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"Invalid --start-date {value!r}; expected YYYY-MM-DD"
        ) from exc


def _parse_tz(value: str) -> str:
    try:
        ZoneInfo(value)
    except ZoneInfoNotFoundError as exc:
        raise argparse.ArgumentTypeError(f"Unknown IANA timezone: {value!r}") from exc
    return value


def build_parser() -> argparse.ArgumentParser:
    """Create the argument parser for `python3 -m tools.sim`."""
    default_target = os.environ.get("HAMWHEEL_TARGET", "http://127.0.0.1:5173")
    default_token = os.environ.get("HAMWHEEL_DEVICE_TOKEN", "")

    parser = argparse.ArgumentParser(
        prog="python3 -m tools.sim",
        description=(
            "Deterministic hamster exercise-wheel simulator (all-day and nocturnal profiles). "
            "Generates realistic multi-day wheel telemetry and optional fault scenarios "
            "with zero third-party dependencies."
        ),
    )
    parser.add_argument(
        "--target",
        default=default_target,
        help="Target base URL (e.g. http://127.0.0.1:5173, :8787, :8000) or 'none' (default: %(default)s)",
    )
    parser.add_argument(
        "--mode",
        choices=("bins", "pulses", "serial"),
        default="bins",
        help="Output/upload mode: 'bins' (/api/v1/bins), 'pulses' (/api/v1/pulses), or 'serial' (micro:bit lines)",
    )
    parser.add_argument(
        "--days",
        type=int,
        default=7,
        help="Number of logical days to simulate, 1..90 (default: %(default)s)",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Deterministic PRNG seed (default: %(default)s)",
    )
    parser.add_argument(
        "--fast",
        action="store_true",
        help="Fast-forward multi-day upload (defaults --batch-size to 60 instead of 1 when --batch-size is omitted)",
    )
    parser.add_argument(
        "--scenario",
        choices=SCENARIOS,
        default="normal",
        help="Simulation scenario preset (default: %(default)s)",
    )
    parser.add_argument(
        "--wheel-diameter-mm",
        type=float,
        default=210.0,
        help="Outer wheel shell diameter in mm (default: %(default)s)",
    )
    parser.add_argument(
        "--track-diameter-mm",
        type=float,
        default=195.0,
        help="Inner running track diameter in mm used for distance/speed (default: %(default)s)",
    )
    parser.add_argument(
        "--device-id",
        default="sim-01",
        help="Simulated device identifier (default: %(default)s)",
    )
    parser.add_argument(
        "--token",
        default=default_token,
        help="Device Bearer token (default: $HAMWHEEL_DEVICE_TOKEN)",
    )
    parser.add_argument(
        "--start-date",
        type=_parse_date,
        default=None,
        help=(
            "First logical day in YYYY-MM-DD format "
            "(default: ends on the most recently completed logical day)"
        ),
    )
    parser.add_argument(
        "--tz",
        type=_parse_tz,
        default="UTC",
        help="IANA timezone name for logical-day boundaries (default: %(default)s)",
    )
    parser.add_argument(
        "--day-cutoff-hour",
        type=int,
        default=0,
        help="Logical day cutoff hour 0..23 (default: %(default)s = 00:00-24:00 all-day)",
    )
    parser.add_argument(
        "--profile",
        choices=ACTIVITY_PROFILES,
        default="all_day",
        help="Activity distribution profile: 'all_day' (24h spread) or 'nocturnal' (default: %(default)s)",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=None,
        help="Bins per POST /api/v1/bins batch, 1..120 (default: 60 for --fast, 1 otherwise)",
    )
    parser.add_argument(
        "--dump-jsonl",
        type=Path,
        default=None,
        help="Write generated bins as deterministic JSONL to this path",
    )
    parser.add_argument(
        "--dump-expected",
        type=Path,
        default=None,
        help="Write expected daily summaries and metadata JSON to this path",
    )
    parser.add_argument(
        "--checksum",
        action="store_true",
        help="Append *XX XOR checksum to lines in --mode serial",
    )
    parser.add_argument(
        "--timeout-s",
        type=float,
        default=15.0,
        help="HTTP request timeout in seconds (default: %(default)s)",
    )
    return parser


def write_jsonl_dump(result: SimulationResult, path: Path) -> None:
    """Write deterministic JSONL of all generated bins."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as fh:
        for b in result.bins:
            fh.write(json.dumps(b.to_jsonl_dict(), sort_keys=True, separators=(",", ":")) + "\n")


def write_expected_dump(result: SimulationResult, path: Path) -> None:
    """Write deterministic JSON of expected daily summaries and simulation metadata."""
    path.parent.mkdir(parents=True, exist_ok=True)
    doc = result.to_expected_document()
    path.write_text(json.dumps(doc, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def _print_report(result: SimulationResult, stats: TransportStats, *, stream=sys.stdout) -> None:
    cfg = result.config
    stream.write(
        f"hamwheel sim | scenario={cfg.scenario} days={cfg.days} seed={cfg.seed} "
        f"device={cfg.device_id} mode={stats.mode} target={stats.target}\n"
    )
    stream.write(
        f"  pulses: raw={len(result.raw_pulses_ms)} accepted={result.accepted_pulses} "
        f"debounced={result.debounced_pulses} | bins={len(result.bins)} "
        f"batches={len(result.upload_batches)} dup_bins={result.duplicate_bins_sent}\n"
    )
    for day in result.expected_days:
        m = day["metrics"]
        alerts = ",".join(day["alerts"]) if day["alerts"] else "none"
        vs_med = f"{m['vs_median_7d_pct']:.1f}%" if m["vs_median_7d_pct"] is not None else "warmup"
        max_spd = f"{m['max_speed_mps']:.2f}m/s" if m["max_speed_mps"] is not None else "n/a"
        stream.write(
            f"  {day['day']}: rev={m['total_rev']:5d} dist={m['distance_m']:8.2f}m "
            f"active={m['active_minutes']:3d}m sessions={m['session_count']:2d} "
            f"max_spd={max_spd:>8s} vs_7d={vs_med:>7s} alerts=[{alerts}]\n"
        )
    if stats.target not in ("none", "stdout"):
        stream.write(
            f"  upload: requests={stats.requests_sent} items={stats.items_sent} "
            f"accepted={stats.accepted_reported} duplicates={stats.duplicates_reported} "
            f"last_ack_seq={stats.last_ack_seq}\n"
        )


def _default_start_date(days: int, tz_name: str, day_cutoff_hour: int) -> date:
    """Pick a start date so the final simulated day is the latest completed logical day."""
    now_local = datetime.now(ZoneInfo(tz_name))
    last_completed = now_local.date() - timedelta(days=1 if now_local.hour >= day_cutoff_hour else 2)
    return last_completed - timedelta(days=days - 1)


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not 1 <= args.days <= 90:
        parser.error(f"days must be in 1..90, got {args.days}")
    if not 0 <= args.day_cutoff_hour <= 23:
        parser.error(f"day_cutoff_hour must be in 0..23, got {args.day_cutoff_hour}")
    if args.timeout_s <= 0:
        parser.error(f"--timeout-s must be > 0, got {args.timeout_s}")

    batch_size = args.batch_size if args.batch_size is not None else (60 if args.fast else 1)
    start_date = (
        args.start_date
        if args.start_date is not None
        else _default_start_date(args.days, args.tz, args.day_cutoff_hour)
    )

    config = SimulationConfig(
        scenario=args.scenario,
        days=args.days,
        seed=args.seed,
        device_id=args.device_id,
        start_date=start_date,
        tz=args.tz,
        day_cutoff_hour=args.day_cutoff_hour,
        profile=args.profile,
        wheel_diameter_mm=args.wheel_diameter_mm,
        track_diameter_mm=args.track_diameter_mm,
        batch_size=batch_size,
        fast=args.fast,
    )
    try:
        config.validate()
    except ValueError as exc:
        parser.error(str(exc))

    result = run_simulation(config)

    if args.dump_jsonl is not None:
        write_jsonl_dump(result, args.dump_jsonl)
    if args.dump_expected is not None:
        write_expected_dump(result, args.dump_expected)

    try:
        if args.mode == "serial":
            stats = emit_serial_lines(result, with_checksum=args.checksum)
            # Keep stdout clean for piping into tools/serial_bridge.py; write summary to stderr.
            _print_report(result, stats, stream=sys.stderr)
        elif args.mode == "pulses":
            stats = send_pulses(
                result,
                target=args.target,
                token=args.token,
                timeout_s=args.timeout_s,
            )
            _print_report(result, stats, stream=sys.stdout)
        else:
            stats = send_bins(
                result,
                target=args.target,
                token=args.token,
                timeout_s=args.timeout_s,
            )
            _print_report(result, stats, stream=sys.stdout)
    except RuntimeError as exc:
        sys.stderr.write(f"error: {exc}\n")
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
