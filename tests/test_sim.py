"""Unit tests for tools/sim, golden fixtures, webhook mock, and secrets policy."""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import io
import json
import math
import random
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from tests.golden.generate_golden import GOLDEN_DIR, GOLDEN_PRESETS, render_golden_json
from tests.mocks.webhook_mock import (
    WebhookMockServer,
    build_parser,
    main as mock_main,
    verify_webhook_signature,
)
from tools.check_secrets_policy import run_policy_checks
from tools.sim.aggregator import DEBOUNCE_MS, BinRecord, PulseAggregator
from tools.sim.cli import main as sim_main
from tools.sim.faults import inject_bounce_pulses
from tools.sim.golden import compute_expected_summaries, compute_session_count, js_round
from tools.sim.scenarios import SimulationConfig, run_simulation
from tools.sim.transport import MAX_PAYLOAD_BYTES, _iter_minute_aligned_chunks, send_pulses


class _MockIngestServer:
    """Minimal stdlib HTTP server mimicking /api/v1/bins and /api/v1/pulses."""

    def __init__(self, *, required_token: str = "") -> None:
        self.required_token = required_token
        self.requests: list[dict[str, Any]] = []
        self._seen_keys: set[tuple[str, int]] = set()
        self._lock = threading.Lock()
        self._server = self._build_server()
        self.port = int(self._server.server_address[1])
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def _build_server(self) -> ThreadingHTTPServer:
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _reply(self, code: int, body: dict[str, Any]) -> None:
                data = json.dumps(body).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_POST(self) -> None:  # noqa: N802
                if parent.required_token:
                    auth = self.headers.get("Authorization", "")
                    if auth != f"Bearer {parent.required_token}":
                        self._reply(401, {"error": {"code": "UNAUTHORIZED", "message": "bad token"}})
                        return

                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                payload = json.loads(raw.decode("utf-8"))

                with parent._lock:
                    parent.requests.append(
                        {
                            "path": self.path,
                            "headers": {k.lower(): v for k, v in self.headers.items()},
                            "byte_len": len(raw),
                            "payload": payload,
                        }
                    )

                    if self.path == "/api/v1/bins":
                        accepted = 0
                        duplicates = 0
                        dev = payload["device_id"]
                        for b in payload["bins"]:
                            key = (dev, int(b.get("end_ts", b["end_ms"])))
                            if key in parent._seen_keys:
                                duplicates += 1
                            else:
                                parent._seen_keys.add(key)
                                accepted += 1
                        self._reply(
                            200,
                            {
                                "ack_seq": payload["seq"],
                                "accepted": accepted,
                                "duplicates": duplicates,
                            },
                        )
                        return

                    if self.path == "/api/v1/pulses":
                        self._reply(
                            200,
                            {
                                "accepted": 1,
                                "duplicates": 0,
                                "bins": 1,
                                "pulses_processed": len(payload),
                                "pulses_debounced": 0,
                            },
                        )
                        return

                self._reply(404, {"error": {"code": "NOT_FOUND", "message": self.path}})

        return ThreadingHTTPServer(("127.0.0.1", 0), Handler)

    def __enter__(self) -> _MockIngestServer:
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self._server.shutdown()
        self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5.0)


class PulseAggregatorTests(unittest.TestCase):
    """Exact parity checks against firmware/pulsecore rules."""

    def test_debounce_15ms_boundary(self) -> None:
        agg = PulseAggregator(base_ts=1_700_000_000, debounce_ms=DEBOUNCE_MS)
        # Pulse at 1000, bounces at 1001..1014 (<15ms -> rejected), valid at 1015 (==15ms -> accepted).
        pulses = [1000, 1001, 1005, 1014, 1015, 1020, 1029, 1030]
        bins = agg.aggregate_stream(pulses, total_duration_ms=60_000)
        self.assertEqual(len(bins), 1)
        self.assertEqual(bins[0].rev, 3)  # 1000, 1015, 1030
        self.assertEqual(bins[0].min_dt_ms, 15)
        self.assertEqual(agg.accepted_pulses, 3)
        self.assertEqual(agg.debounced_pulses, 5)

    def test_half_open_60s_bin_boundaries_and_cross_minute_dt(self) -> None:
        agg = PulseAggregator(base_ts=1_700_000_000)
        # 59_999 belongs to bin 0 [0, 60000); 60_000 belongs to bin 1 [60000, 120000).
        # dt = 60_200 - 59_800 = 400 ms crosses the minute boundary cleanly.
        bins = agg.aggregate_stream([59_800, 60_200], total_duration_ms=120_000)
        self.assertEqual(len(bins), 2)
        self.assertEqual(bins[0].end_ms, 60_000)
        self.assertEqual(bins[0].rev, 1)
        self.assertIsNone(bins[0].min_dt_ms)  # First pulse after boot -> None
        self.assertEqual(bins[1].end_ms, 120_000)
        self.assertEqual(bins[1].rev, 1)
        self.assertEqual(bins[1].min_dt_ms, 400)  # Cross-minute dt preserved

    def test_min_dt_none_after_idle_over_60s(self) -> None:
        agg = PulseAggregator(base_ts=1_700_000_000)
        # 10_000 -> 70_000 (dt == 60_000 -> valid) -> 130_001 (dt == 60_001 -> None!)
        bins = agg.aggregate_stream([10_000, 70_000, 130_001], total_duration_ms=240_000)
        self.assertEqual(len(bins), 4)
        self.assertIsNone(bins[0].min_dt_ms)
        self.assertEqual(bins[1].min_dt_ms, 60_000)
        self.assertIsNone(bins[2].min_dt_ms)
        self.assertEqual(bins[3].rev, 0)
        self.assertIsNone(bins[3].min_dt_ms)

    def test_bounce_injection_produces_zero_extra_revs_after_debounce(self) -> None:
        base_pulses = [5_000 + i * 500 for i in range(100)]
        rng = random.Random(77)
        noisy_pulses = inject_bounce_pulses(base_pulses, rng, rate=0.9, min_dt_ms=1, max_dt_ms=12)
        self.assertGreater(len(noisy_pulses), len(base_pulses))

        clean_agg = PulseAggregator(base_ts=1_700_000_000)
        noisy_agg = PulseAggregator(base_ts=1_700_000_000)
        clean_bins = clean_agg.aggregate_stream(base_pulses, total_duration_ms=120_000)
        noisy_bins = noisy_agg.aggregate_stream(noisy_pulses, total_duration_ms=120_000)

        self.assertEqual(clean_bins, noisy_bins)
        self.assertEqual(noisy_agg.debounced_pulses, len(noisy_pulses) - len(base_pulses))


class GoldenDomainRulesTests(unittest.TestCase):
    """Domain metric & warmup-guard checks."""

    def test_session_gap_boundary(self) -> None:
        base = 1_700_000_040
        # Gap of 4 inactive minutes (5 * 60s delta) -> same session.
        self.assertEqual(compute_session_count([base, base + 5 * 60]), 1)
        # Gap of 5 inactive minutes (6 * 60s delta) -> 2 sessions.
        self.assertEqual(compute_session_count([base, base + 6 * 60]), 2)
        self.assertEqual(compute_session_count([]), 0)

    def test_three_day_warmup_guard_suppresses_alerts(self) -> None:
        cfg = SimulationConfig(scenario="low_activity", days=3, seed=102, fast=True)
        res = run_simulation(cfg)
        for day in res.expected_days:
            self.assertIsNone(day["metrics"]["vs_median_7d_pct"])
            self.assertEqual(day["alerts"], [])

    def test_golden_parity_rounding_and_domain_edge_cases(self) -> None:
        # JS half-up rounding (not Python banker's rounding)
        self.assertEqual(js_round(0.005, 2), 0.01)
        self.assertEqual(js_round(2.675, 2), 2.68)
        self.assertEqual(js_round(1.25, 1), 1.3)

        # Day 1 has < 720 bins (low coverage) with rev > 0, plus a rev=0 bin with bogus min_dt_ms.
        # Day 2 should still compute vs_prev_day_pct (matches aggregate.ts), and rev=0 min_dt_ms is ignored.
        day1_start = 1_764_547_200  # 2025-12-01T00:00:00Z
        bins = [
            BinRecord(seq=1, end_ms=60_000, end_ts=day1_start + 60, rev=0, min_dt_ms=150),
            BinRecord(seq=2, end_ms=120_000, end_ts=day1_start + 120, rev=100, min_dt_ms=400),
            BinRecord(seq=3, end_ms=86_460_000, end_ts=day1_start + 86_400 + 60, rev=150, min_dt_ms=300),
        ]
        summaries = compute_expected_summaries(
            bins,
            device_id="sim-01",
            start_date=date(2025, 12, 1),
            days=2,
            track_diameter_mm=195.0,
            tz_name="UTC",
            day_cutoff_hour=0,
        )
        self.assertEqual(len(summaries), 2)
        d1, d2 = summaries
        circ = math.pi * 0.195
        # rev=0 bin's 150ms must be ignored; 400ms speed used instead
        stored_d1_speed = js_round(circ * 1000.0 / 400.0, 4)
        self.assertEqual(d1["metrics"]["max_speed_mps"], js_round(stored_d1_speed, 2))
        self.assertEqual(d1["metrics"]["max_speed_kmh"], js_round(stored_d1_speed * 3.6, 2))
        # vs_prev_day_pct uses 2-decimal rounded distances and does not require prev coverage >= 720
        expected_vs_prev = js_round((d2["metrics"]["distance_m"] / d1["metrics"]["distance_m"]) * 100.0, 1)
        self.assertEqual(d2["metrics"]["vs_prev_day_pct"], expected_vs_prev)


class SimulatorScenarioTests(unittest.TestCase):
    """Determinism, realism, and 5-scenario validation."""

    def test_byte_identical_determinism_across_runs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            jsonl_a = tmp_path / "a.jsonl"
            jsonl_b = tmp_path / "b.jsonl"
            exp_a = tmp_path / "a.json"
            exp_b = tmp_path / "b.json"

            args_base = [
                "--target",
                "none",
                "--scenario",
                "noisy",
                "--days",
                "5",
                "--seed",
                "12345",
                "--start-date",
                "2026-12-01",
                "--fast",
            ]
            with contextlib.redirect_stdout(io.StringIO()):
                rc_a = sim_main(args_base + ["--dump-jsonl", str(jsonl_a), "--dump-expected", str(exp_a)])
                rc_b = sim_main(args_base + ["--dump-jsonl", str(jsonl_b), "--dump-expected", str(exp_b)])
            self.assertEqual(rc_a, 0)
            self.assertEqual(rc_b, 0)
            self.assertEqual(jsonl_a.read_bytes(), jsonl_b.read_bytes())
            self.assertEqual(exp_a.read_bytes(), exp_b.read_bytes())

            # Different seed must produce different output.
            exp_c = tmp_path / "c.json"
            with contextlib.redirect_stdout(io.StringIO()):
                sim_main(
                    [
                        "--target",
                        "none",
                        "--scenario",
                        "noisy",
                        "--days",
                        "5",
                        "--seed",
                        "54321",
                        "--start-date",
                        "2026-12-01",
                        "--fast",
                        "--dump-expected",
                        str(exp_c),
                    ]
                )
            self.assertNotEqual(exp_a.read_bytes(), exp_c.read_bytes())

    def test_normal_scenario_all_day_default(self) -> None:
        res = run_simulation(SimulationConfig(scenario="normal", days=7, seed=42, fast=True))
        self.assertEqual(len(res.bins), 7 * 1440)
        self.assertEqual(len(res.expected_days), 7)
        self.assertEqual(res.config.day_cutoff_hour, 0)
        self.assertEqual(res.config.profile, "all_day")

        for idx, day in enumerate(res.expected_days):
            m = day["metrics"]
            self.assertGreaterEqual(m["distance_m"], 2000.0)
            self.assertLessEqual(m["distance_m"], 6000.0)
            self.assertGreaterEqual(m["session_count"], 5)
            self.assertIsNotNone(m["max_speed_mps"])
            self.assertLessEqual(m["max_speed_mps"], 5.0)
            self.assertEqual(day["alerts"], [])
            # All-day profile has meaningful activity in both daytime (06:00-18:00) and night.
            hourly = day["hourly_distance_m"]
            self.assertEqual(len(hourly), 24)
            daytime_share = sum(hourly[6:18]) / max(1.0, sum(hourly))
            self.assertGreater(daytime_share, 0.25)
            self.assertLess(daytime_share, 0.75)
            if idx < 3:
                self.assertIsNone(m["vs_median_7d_pct"])
            else:
                self.assertIsNotNone(m["vs_median_7d_pct"])

    def test_normal_scenario_nocturnal_profile(self) -> None:
        res = run_simulation(
            SimulationConfig(
                scenario="normal",
                days=7,
                seed=42,
                day_cutoff_hour=12,
                profile="nocturnal",
                fast=True,
            )
        )
        for day in res.expected_days:
            hourly = day["hourly_distance_m"]
            # With day_cutoff_hour=12, offsets 7..18 correspond to 19:00..06:59 local time.
            nocturnal_share = sum(hourly[7:19]) / max(1.0, sum(hourly))
            self.assertGreater(nocturnal_share, 0.75)

    def test_low_activity_scenario_triggers_alert(self) -> None:
        res = run_simulation(SimulationConfig(scenario="low_activity", days=7, seed=102, fast=True))
        final_day = res.expected_days[-1]
        self.assertIn("low_activity", final_day["alerts"])
        self.assertLess(final_day["metrics"]["vs_median_7d_pct"], 30.0)
        for prior in res.expected_days[:-1]:
            self.assertEqual(prior["alerts"], [])

    def test_spike_scenario_triggers_high_spike_and_caps_max_speed(self) -> None:
        res = run_simulation(SimulationConfig(scenario="spike", days=7, seed=203, fast=True))
        final_day = res.expected_days[-1]
        self.assertIn("high_spike", final_day["alerts"])
        self.assertGreater(final_day["metrics"]["vs_median_7d_pct"], 300.0)
        self.assertLessEqual(final_day["metrics"]["max_speed_mps"], 5.0)

    def test_offline_scenario_burst_duplicate_and_idempotency(self) -> None:
        res = run_simulation(SimulationConfig(scenario="offline", days=7, seed=304, fast=True))
        self.assertEqual(res.max_upload_gap_minutes, 180)
        self.assertEqual(res.duplicate_bins_sent, 120)
        self.assertIn("offline", res.expected_days[-1]["alerts"])

        # Verify 120-bin burst + 120-bin duplicate retry + 60-bin remainder exist in upload plan.
        gap_indices = [i for i, b in enumerate(res.upload_batches) if b.gap_before_minutes == 180]
        self.assertEqual(len(gap_indices), 1)
        idx = gap_indices[0]
        self.assertEqual(len(res.upload_batches[idx].bins), 120)
        self.assertFalse(res.upload_batches[idx].is_duplicate_retry)
        self.assertEqual(len(res.upload_batches[idx + 1].bins), 120)
        self.assertTrue(res.upload_batches[idx + 1].is_duplicate_retry)
        self.assertEqual(res.upload_batches[idx + 1].seq, res.upload_batches[idx].seq)
        self.assertEqual(len(res.upload_batches[idx + 2].bins), 60)

        # Deduplicated expected summary must match summary computed directly on unique bins.
        direct_summaries = compute_expected_summaries(
            res.bins,
            device_id=res.config.device_id,
            start_date=res.config.start_date,
            days=res.config.days,
            track_diameter_mm=res.config.track_diameter_mm,
            tz_name=res.config.tz,
            day_cutoff_hour=res.config.day_cutoff_hour,
            offline_gaps_by_day={res.expected_days[-1]["day"]: 180},
        )
        self.assertEqual(res.expected_days, direct_summaries)

    def test_noisy_scenario_debounces_bounces_without_false_alerts(self) -> None:
        res = run_simulation(SimulationConfig(scenario="noisy", days=7, seed=405, fast=True))
        self.assertGreater(res.debounced_pulses, 5000)
        for day in res.expected_days:
            self.assertEqual(day["alerts"], [])

    def test_http_bins_and_pulses_upload_modes(self) -> None:
        with _MockIngestServer(required_token="dev-sim-token") as srv:
            with contextlib.redirect_stdout(io.StringIO()):
                rc = sim_main(
                    [
                        "--target",
                        srv.url,
                        "--mode",
                        "bins",
                        "--scenario",
                        "offline",
                        "--days",
                        "1",
                        "--seed",
                        "42",
                        "--fast",
                        "--token",
                        "dev-sim-token",
                    ]
                )
            self.assertEqual(rc, 0)
            self.assertGreater(len(srv.requests), 0)
            for req in srv.requests:
                self.assertEqual(req["path"], "/api/v1/bins")
                self.assertEqual(req["headers"]["user-agent"], "hamwheel-sim/0.1.0")
                self.assertLessEqual(req["byte_len"], MAX_PAYLOAD_BYTES)
                self.assertLessEqual(len(req["payload"]["bins"]), 120)
                for b in req["payload"]["bins"]:
                    self.assertIn("end_ts", b)
                    self.assertLessEqual(b["end_ms"], req["payload"]["now_ms"])

        with _MockIngestServer(required_token="dev-sim-token") as srv:
            with contextlib.redirect_stdout(io.StringIO()):
                rc = sim_main(
                    [
                        "--target",
                        srv.url,
                        "--mode",
                        "pulses",
                        "--scenario",
                        "normal",
                        "--days",
                        "1",
                        "--seed",
                        "42",
                        "--token",
                        "dev-sim-token",
                    ]
                )
            self.assertEqual(rc, 0)
            self.assertGreater(len(srv.requests), 0)
            first_pulse = srv.requests[0]["payload"][0]
            self.assertEqual(first_pulse["device_id"], "sim-01")
            self.assertTrue(first_pulse["t"].endswith("Z"))

    def test_send_pulses_aligns_chunks_on_minute_boundaries(self) -> None:
        # Minute 0: 4 pulses, Minute 1: 4 pulses, Minute 2: 4 pulses; chunk_size=6 must cut at 4, 8, 12.
        pulses = [
            1_000, 10_000, 20_000, 50_000,
            61_000, 70_000, 80_000, 110_000,
            121_000, 130_000, 140_000, 170_000,
        ]
        chunks = _iter_minute_aligned_chunks(pulses, base_ts=1_764_547_200, chunk_size=6)
        self.assertEqual([len(c) for c in chunks], [4, 4, 4])
        # Verify adjacent chunks never share a UTC minute bucket.
        for prev_c, next_c in zip(chunks, chunks[1:]):
            self.assertNotEqual(prev_c[-1] // 60_000, next_c[0] // 60_000)

        # Also test via send_pulses reading `pulses_processed`.
        sim_res = run_simulation(SimulationConfig(scenario="normal", days=1, seed=42, fast=True))
        with _MockIngestServer() as srv:
            stats = send_pulses(sim_res, target=srv.url, chunk_size=500)
            self.assertEqual(stats.items_sent, len(sim_res.raw_pulses_ms))
            self.assertEqual(stats.accepted_reported, len(sim_res.raw_pulses_ms))
            # Check no minute string (YYYY-MM-DDTHH:MM) is split across consecutive requests.
            seen_minutes: set[str] = set()
            for req in srv.requests:
                req_minutes = {p["t"][:16] for p in req["payload"]}
                self.assertTrue(seen_minutes.isdisjoint(req_minutes))
                seen_minutes.update(req_minutes)

    def test_cli_validates_days_and_cutoff_before_default_start_date(self) -> None:
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as ctx_days:
                sim_main(["--target", "none", "--days", "999999999"])
            self.assertEqual(ctx_days.exception.code, 2)
            with self.assertRaises(SystemExit) as ctx_cutoff:
                sim_main(["--target", "none", "--day-cutoff-hour", "25"])
            self.assertEqual(ctx_cutoff.exception.code, 2)


class GoldenFixturesAndExamplesTests(unittest.TestCase):
    """Verify committed golden fixtures and example JSON integrity."""

    def test_committed_golden_fixtures_match_generator(self) -> None:
        for filename, cfg in GOLDEN_PRESETS:
            fixture_path = GOLDEN_DIR / filename
            self.assertTrue(fixture_path.is_file(), f"Missing golden fixture {filename}")
            self.assertEqual(
                fixture_path.read_text(encoding="utf-8"),
                render_golden_json(cfg),
            )

    def test_sample_day_example_json_is_internally_consistent(self) -> None:
        sample_path = Path(__file__).resolve().parent.parent / "examples" / "sample_day.json"
        data = json.loads(sample_path.read_text(encoding="utf-8"))
        self.assertTrue(data["window_start"].endswith("T00:00:00+09:00"))
        self.assertTrue(data["window_end"].endswith("T00:00:00+09:00"))
        self.assertEqual(len(data["hourly_distance_m"]), 24)
        self.assertAlmostEqual(
            sum(data["hourly_distance_m"]),
            data["metrics"]["distance_m"],
            places=2,
        )
        expected_dist = js_round(data["metrics"]["total_rev"] * math.pi * 0.195, 2)
        self.assertEqual(data["metrics"]["distance_m"], expected_dist)
        self.assertIn("not a veterinary diagnosis", data["disclaimer"].lower())


class WebhookMockAndPolicyTests(unittest.TestCase):
    """Verify tests/mocks/webhook_mock.py and tools/check_secrets_policy.py."""

    def test_webhook_mock_captures_payload_headers_status_and_delay(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            log_file = Path(tmp) / "hook.jsonl"
            with WebhookMockServer(status=503, delay_ms=80, log_file=log_file, quiet=True) as srv:
                t0 = time.monotonic()
                req = urllib.request.Request(
                    f"{srv.url}/hook",
                    data=json.dumps({"day": "2026-12-07", "alerts": ["low_activity"]}).encode("utf-8"),
                    headers={
                        "Content-Type": "application/json",
                        "X-Automation-Key": "test-key",
                    },
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req, timeout=5.0)
                ctx.exception.close()
                elapsed_ms = (time.monotonic() - t0) * 1000.0
                self.assertEqual(ctx.exception.code, 503)
                self.assertGreaterEqual(elapsed_ms, 65.0)

                self.assertEqual(len(srv.requests), 1)
                rec = srv.requests[0]
                self.assertEqual(rec["path"], "/hook")
                self.assertEqual(rec["headers"]["x-automation-key"], "test-key")
                self.assertEqual(rec["body_json"]["alerts"], ["low_activity"])
                self.assertIsNone(rec["signature_valid"])
                self.assertTrue(log_file.is_file())
                logged = json.loads(log_file.read_text(encoding="utf-8").strip())
                self.assertEqual(logged["status_returned"], 503)
                self.assertIsNone(logged["signature_valid"])

    def _post_webhook(
        self, url: str, body: bytes, headers: dict[str, str] | None = None
    ) -> tuple[int, dict[str, Any]]:
        hdrs = {"Content-Type": "application/json"}
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(url, data=body, headers=hdrs, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5.0) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            try:
                payload = json.loads(err.read().decode("utf-8"))
                return err.code, payload
            finally:
                err.close()

    @staticmethod
    def _sign_body(secret: str, ts_sec: int, raw_body: bytes) -> str:
        msg = f"{ts_sec}.".encode("utf-8") + raw_body
        digest = hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()
        return f"sha256={digest}"

    def test_verify_webhook_signature_reference_vectors_and_edge_cases(self) -> None:
        self.assertTrue(
            verify_webhook_signature(
                "test-signing-secret",
                "1765195500",
                "sha256=136d9162031f9fc0a35d63afdd3e0eb508f48bf550be255c82e65c035b8aa761",
                b'{"event":"daily_summary"}',
                now_sec=1765195500,
                tolerance_sec=300,
            )
        )
        self.assertTrue(
            verify_webhook_signature(
                "test-signing-secret",
                "1765195500",
                "sha256=4afaf65812f4089effe0749d6dca74cc7c3bb061acef8bb743d2598ba38d5909",
                '{"device_label":"もち","text":"走行距離: 2524.0 m"}'.encode("utf-8"),
                now_sec=1765195500,
                tolerance_sec=300,
            )
        )
        # Non-digit / negative / float / underscore timestamps and malformed signatures must fail cleanly.
        for bad_ts in ("not-a-number", "-5", "1765195500.5", "1765_195500", ""):
            self.assertFalse(
                verify_webhook_signature(
                    "test-signing-secret",
                    bad_ts,
                    "sha256=" + "0" * 64,
                    b"{}",
                    now_sec=1765195500,
                )
            )
        self.assertFalse(
            verify_webhook_signature(
                "test-signing-secret",
                "1765195500",
                "136d9162031f9fc0a35d63afdd3e0eb508f48bf550be255c82e65c035b8aa761",  # missing sha256=
                b'{"event":"daily_summary"}',
                now_sec=1765195500,
            )
        )

    def test_webhook_mock_hmac_verification_accepts_valid_and_rejects_tampered_missing_expired(self) -> None:
        secret = "test-signing-secret"
        with WebhookMockServer(verify_secret=secret, verify_tolerance_sec=300, quiet=True) as srv:
            now_sec = int(time.time())

            # 1. Valid ASCII payload -> 200
            ascii_body = b'{"event":"daily_summary","device_id":"sim-01"}'
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                ascii_body,
                {
                    "X-Hamwheel-Timestamp": str(now_sec),
                    "X-Hamwheel-Signature": self._sign_body(secret, now_sec, ascii_body),
                },
            )
            self.assertEqual(status, 200)
            self.assertEqual(payload, {"ok": True, "received": True})
            self.assertTrue(srv.requests[-1]["signature_valid"])
            self.assertEqual(srv.requests[-1]["status_returned"], 200)

            # 2. Valid Japanese multi-byte UTF-8 payload -> 200
            ja_body = json.dumps(
                {"device_label": "もち", "text": "走行距離: 2524.0 m"}, ensure_ascii=False
            ).encode("utf-8")
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                ja_body,
                {
                    "X-Hamwheel-Timestamp": str(now_sec),
                    "X-Hamwheel-Signature": self._sign_body(secret, now_sec, ja_body),
                },
            )
            self.assertEqual(status, 200)
            self.assertTrue(srv.requests[-1]["signature_valid"])

            # 3. Tampered body -> 401
            sig_for_original = self._sign_body(secret, now_sec, ascii_body)
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                b'{"event":"daily_summary","device_id":"tampered"}',
                {
                    "X-Hamwheel-Timestamp": str(now_sec),
                    "X-Hamwheel-Signature": sig_for_original,
                },
            )
            self.assertEqual(status, 401)
            self.assertEqual(payload, {"ok": False, "error": "invalid_signature"})
            self.assertIs(srv.requests[-1]["signature_valid"], False)
            self.assertEqual(srv.requests[-1]["status_returned"], 401)

            # 4. Missing signature or timestamp headers -> 401
            for hdrs in (
                {},
                {"X-Hamwheel-Timestamp": str(now_sec)},
                {"X-Hamwheel-Signature": sig_for_original},
            ):
                status, payload = self._post_webhook(f"{srv.url}/webhook", ascii_body, hdrs)
                self.assertEqual(status, 401)
                self.assertEqual(payload, {"ok": False, "error": "invalid_signature"})
                self.assertIs(srv.requests[-1]["signature_valid"], False)

            # 5. Timestamp outside tolerance window (301s old and 301s ahead) -> 401
            for expired_ts in (now_sec - 301, now_sec + 301):
                status, payload = self._post_webhook(
                    f"{srv.url}/webhook",
                    ascii_body,
                    {
                        "X-Hamwheel-Timestamp": str(expired_ts),
                        "X-Hamwheel-Signature": self._sign_body(secret, expired_ts, ascii_body),
                    },
                )
                self.assertEqual(status, 401)
                self.assertEqual(payload, {"ok": False, "error": "invalid_signature"})
                self.assertIs(srv.requests[-1]["signature_valid"], False)

    def test_webhook_mock_cli_parser_verify_options(self) -> None:
        defaults = build_parser().parse_args([])
        self.assertIsNone(defaults.verify_secret)
        self.assertEqual(defaults.verify_tolerance_sec, 300)

        custom = build_parser().parse_args(
            ["--verify-secret", "cli-secret", "--verify-tolerance-sec", "120"]
        )
        self.assertEqual(custom.verify_secret, "cli-secret")
        self.assertEqual(custom.verify_tolerance_sec, 120)

    def test_webhook_mock_padded_secret_uses_raw_untrimmed_bytes(self) -> None:
        padded_secret = "  padded-secret  "
        self.assertTrue(
            verify_webhook_signature(
                padded_secret,
                "1765195500",
                "sha256=a3332daa715e36f6671e0df167d96073863be68738c8ce4c2f8d765d42e8a161",
                b'{"event":"daily_summary"}',
                now_sec=1765195500,
            )
        )
        with WebhookMockServer(verify_secret=padded_secret, verify_tolerance_sec=300, quiet=True) as srv:
            now_sec = int(time.time())
            body = b'{"event":"daily_summary"}'
            # Untrimmed secret succeeds (200)
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                body,
                {
                    "X-Hamwheel-Timestamp": str(now_sec),
                    "X-Hamwheel-Signature": self._sign_body(padded_secret, now_sec, body),
                },
            )
            self.assertEqual(status, 200)
            self.assertEqual(payload, {"ok": True, "received": True})
            self.assertIs(srv.requests[-1]["signature_valid"], True)

            # Trimmed secret must NOT verify against padded secret (401)
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                body,
                {
                    "X-Hamwheel-Timestamp": str(now_sec),
                    "X-Hamwheel-Signature": self._sign_body(padded_secret.strip(), now_sec, body),
                },
            )
            self.assertEqual(status, 401)
            self.assertEqual(payload, {"ok": False, "error": "invalid_signature"})
            self.assertIs(srv.requests[-1]["signature_valid"], False)

    def test_webhook_mock_rejects_explicit_empty_or_whitespace_verify_secret(self) -> None:
        for blank in ("", "   ", "\t\n"):
            with self.assertRaises(ValueError):
                WebhookMockServer(verify_secret=blank)
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as parse_ctx:
                    build_parser().parse_args(["--verify-secret", blank])
                self.assertEqual(parse_ctx.exception.code, 2)
                with self.assertRaises(SystemExit) as main_ctx:
                    mock_main(["--verify-secret", blank])
                self.assertEqual(main_ctx.exception.code, 2)

        # Omitting verify_secret (None) stays in unverified compatibility mode
        with WebhookMockServer(verify_secret=None, quiet=True) as srv:
            status, payload = self._post_webhook(f"{srv.url}/webhook", b'{"event":"daily_summary"}')
            self.assertEqual(status, 200)
            self.assertEqual(payload, {"ok": True, "received": True})
            self.assertIsNone(srv.requests[-1]["signature_valid"])

    def test_webhook_mock_handles_huge_5000_digit_timestamp_without_500(self) -> None:
        huge_ts = "9" * 5000
        self.assertFalse(
            verify_webhook_signature(
                "test-signing-secret",
                huge_ts,
                "sha256=" + "0" * 64,
                b'{"event":"daily_summary"}',
                now_sec=1765195500,
            )
        )
        with WebhookMockServer(verify_secret="test-signing-secret", quiet=True) as srv:
            status, payload = self._post_webhook(
                f"{srv.url}/webhook",
                b'{"event":"daily_summary"}',
                {
                    "X-Hamwheel-Timestamp": huge_ts,
                    "X-Hamwheel-Signature": "sha256=" + "0" * 64,
                },
            )
            self.assertEqual(status, 401)
            self.assertEqual(payload, {"ok": False, "error": "invalid_signature"})
            self.assertIs(srv.requests[-1]["signature_valid"], False)
            self.assertEqual(srv.requests[-1]["status_returned"], 401)

    def test_secrets_policy_detects_violations_and_passes_clean_repo(self) -> None:
        clean_gitignore = (
            ".env\n"
            ".env.*\n"
            ".dev.vars\n"
            "config.json\n"
            "firmware/**/config.json\n"
            "firmware/**/secrets.h\n"
            "secrets.json\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Clean synthetic repository (non-git fallback path)
            (root / ".gitignore").write_text(clean_gitignore, encoding="utf-8")
            (root / "firmware" / "esp32-m5atom").mkdir(parents=True)
            (root / "firmware" / "esp32-m5atom" / "main.cpp").write_text(
                "/* Never call setInsecure() in production */\nvoid setup() {}\n",
                encoding="utf-8",
            )
            self.assertEqual(run_policy_checks(root), [])

            # Missing secrets.json in .gitignore
            (root / ".gitignore").write_text(".env\n.env.*\n.dev.vars\nconfig.json\nfirmware/**/secrets.h\n", encoding="utf-8")
            v_ignore = run_policy_checks(root)
            self.assertTrue(any("secrets.json" in v for v in v_ignore))
            (root / ".gitignore").write_text(clean_gitignore, encoding="utf-8")

            # Inline /*...*/ comment followed by forbidden TLS bypass MUST be caught!
            inline_bypass = "/* ok */ client." + "set" + "Insecure();\n"
            (root / "firmware" / "esp32-m5atom" / "main.cpp").write_text(inline_bypass, encoding="utf-8")
            v_tls = run_policy_checks(root)
            self.assertTrue(any("setInsecure" in v for v in v_tls))

            # ESP-IDF build flag in platformio.ini MUST be caught!
            (root / "firmware" / "esp32-m5atom" / "main.cpp").write_text("void ok() {}\n", encoding="utf-8")
            (root / "firmware" / "esp32-m5atom" / "platformio.ini").write_text(
                "[env:m5atom]\nbuild_flags = -DCONFIG_ESP_TLS_INSECURE=1\n",
                encoding="utf-8",
            )
            v_pio = run_policy_checks(root)
            self.assertTrue(any("CONFIG_ESP_TLS_INSECURE" in v for v in v_pio))
            (root / "firmware" / "esp32-m5atom" / "platformio.ini").unlink()

            # Python/MicroPython TLS bypasses (CERT_NONE, CERT_OPTIONAL, check_hostname=False)
            (root / "firmware" / "pico-w").mkdir(parents=True)
            bad_py_tls = (
                "ctx.verify_mode = ssl." + "CERT" + "_NONE\n"
                "ctx.check_" + "hostname = False\n"
            )
            (root / "firmware" / "pico-w" / "main.py").write_text(bad_py_tls, encoding="utf-8")
            v_cert = run_policy_checks(root)
            self.assertTrue(any("CERT_NONE" in v for v in v_cert))
            self.assertTrue(any("check_hostname=False" in v for v in v_cert))
            (root / "firmware" / "pico-w" / "main.py").write_text("pass\n", encoding="utf-8")

            # Hardcoded API key, Slack webhook, and ENCRYPTED PRIVATE KEY detection
            fake_key = "sk-" + "AbCdEfGhIjKlMnOpQrStUvWxYz012345"
            fake_slack = "https://hooks.slack.com/services/T12345678/B12345678/" + "AbCdEfGhIjKlMnOpQrStUvWx"
            fake_pem = "-----BEGIN ENCRYPTED " + "PRIVATE KEY-----"
            (root / "leak.py").write_text(
                f"API_KEY = '{fake_key}'\nHOOK = '{fake_slack}'\nKEY = '{fake_pem}'\n",
                encoding="utf-8",
            )
            v_key = run_policy_checks(root)
            self.assertTrue(any("API key" in v for v in v_key))
            self.assertTrue(any("Slack incoming webhook" in v for v in v_key))
            self.assertTrue(any("Private key block" in v for v in v_key))

    def test_secrets_policy_git_repo_skips_gitignored_env(self) -> None:
        clean_gitignore = (
            ".env\n"
            ".env.*\n"
            ".dev.vars\n"
            "config.json\n"
            "firmware/**/config.json\n"
            "firmware/**/secrets.h\n"
            "secrets.json\n"
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc = subprocess.run(
                ["git", "init", "-q", str(root)],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            (root / ".gitignore").write_text(clean_gitignore, encoding="utf-8")
            # Local gitignored .env with a real-looking secret must NOT trigger a false positive.
            fake_key = "sk-" + "AbCdEfGhIjKlMnOpQrStUvWxYz012345"
            (root / ".env").write_text(f"LLM_API_KEY={fake_key}\n", encoding="utf-8")
            self.assertEqual(run_policy_checks(root), [])

            # Untracked non-ignored file with the same secret MUST trigger a violation.
            (root / "leaked.py").write_text(f"KEY = '{fake_key}'\n", encoding="utf-8")
            violations = run_policy_checks(root)
            self.assertTrue(any("leaked.py" in v and "API key" in v for v in violations))


if __name__ == "__main__":
    unittest.main()
