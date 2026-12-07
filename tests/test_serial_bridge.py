"""Unit and round-trip HTTP tests for tools/serial_bridge.py."""

from __future__ import annotations

import contextlib
import io
import json
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from unittest import mock

from tools.serial_bridge import (
    SerialBin,
    SerialBridge,
    SerialHello,
    compute_checksum,
    main as bridge_main,
    parse_serial_line,
    post_bins_batch,
)
from tools.sim.scenarios import SimulationConfig, run_simulation
from tools.sim.transport import emit_serial_lines, format_serial_checksum

REPO_ROOT = Path(__file__).resolve().parent.parent


class _MockBinsServer:
    """Minimal stdlib /api/v1/bins mock server for testing serial_bridge.py."""

    def __init__(self, *, status_code: int = 200, required_token: str = "") -> None:
        self.status_code = status_code
        self.required_token = required_token
        self.requests: list[dict[str, Any]] = []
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

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length)
                payload = json.loads(raw.decode("utf-8"))
                headers = {k.lower(): v for k, v in self.headers.items()}

                with parent._lock:
                    parent.requests.append(
                        {"path": self.path, "headers": headers, "payload": payload}
                    )

                if parent.required_token and headers.get("authorization") != f"Bearer {parent.required_token}":
                    resp = {"error": {"code": "UNAUTHORIZED", "message": "Invalid token"}}
                    code = 401
                elif parent.status_code != 200:
                    resp = {"error": {"code": "TEMP_UNAVAILABLE", "message": "retry"}}
                    code = parent.status_code
                else:
                    resp = {
                        "ack_seq": payload["seq"],
                        "accepted": len(payload["bins"]),
                        "duplicates": 0,
                    }
                    code = 200

                data = json.dumps(resp).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        return ThreadingHTTPServer(("127.0.0.1", 0), Handler)

    def __enter__(self) -> _MockBinsServer:
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self._server.shutdown()
        self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5.0)


class SerialLineParserTests(unittest.TestCase):
    """Parsing and optional *XX checksum verification tests."""

    def test_parse_hello_and_bin_without_checksum(self) -> None:
        h = parse_serial_line("H,12345,0.1.0-microbit\n")
        self.assertEqual(h, SerialHello(now_ms=12345, fw="0.1.0-microbit"))

        b1 = parse_serial_line("B,1,60000,0,-\n")
        self.assertEqual(b1, SerialBin(seq=1, end_ms=60000, rev=0, min_dt_ms=None))

        b2 = parse_serial_line("B,2,120000,17,310\n")
        self.assertEqual(b2, SerialBin(seq=2, end_ms=120000, rev=17, min_dt_ms=310))

        self.assertIsNone(parse_serial_line("   \n"))
        self.assertIsNone(parse_serial_line("# debug note\n"))

    def test_parse_valid_and_invalid_checksum(self) -> None:
        raw_bin = "B,42,2520000,19,295"
        signed = format_serial_checksum(raw_bin)
        self.assertEqual(signed, f"{raw_bin}*{compute_checksum(raw_bin)}")
        parsed = parse_serial_line(signed)
        self.assertEqual(parsed, SerialBin(seq=42, end_ms=2520000, rev=19, min_dt_ms=295))

        bad = f"{raw_bin}*00" if compute_checksum(raw_bin) != "00" else f"{raw_bin}*FF"
        with self.assertRaises(ValueError):
            parse_serial_line(bad)

    def test_parse_rejects_malformed_lines(self) -> None:
        raw_bin = "B,1,60000,10,400"
        cs = compute_checksum(raw_bin)
        for bad in (
            "X,1,2,3",
            "B,1,60000,10",
            "B,-1,60000,0,-",
            "B,1,60000,1,99999",
            "B,1,60000,0,400",  # rev == 0 with non-null min_dt_ms
            f"{raw_bin}* {cs}",  # space after '*' in checksum
        ):
            with self.assertRaises(ValueError, msg=f"Should reject {bad!r}"):
                parse_serial_line(bad)


class SerialBridgeRoundTripTests(unittest.TestCase):
    """Stdin-to-HTTP round-trip tests with ACK,<seq> verification."""

    def test_bridge_in_process_batching_headers_and_acks(self) -> None:
        acks: list[str] = []
        errs = io.StringIO()
        with _MockBinsServer(required_token="bridge-secret") as srv:
            bridge = SerialBridge(
                target=srv.url,
                device_id="mb-bench-01",
                token="bridge-secret",
                batch_size=3,
                ack_writer=acks.append,
                err_stream=errs,
            )
            lines = [
                format_serial_checksum("H,0,0.1.0-mb"),
                format_serial_checksum("B,1,60000,0,-"),
                format_serial_checksum("B,2,120000,12,410"),
                "B,3,180000,15,380",
                "B,4,240000,0,-",
                "B,5,300000,8,520*BAD",  # Invalid checksum -> skipped without aborting
                "B,6,360000,9,500",
            ]
            for line in lines:
                self.assertTrue(bridge.feed_line(line))
            self.assertTrue(bridge.flush())

            self.assertEqual(acks, ["ACK,3\n", "ACK,6\n"])
            self.assertEqual(len(srv.requests), 2)

            req0 = srv.requests[0]
            self.assertEqual(req0["path"], "/api/v1/bins")
            self.assertEqual(req0["headers"]["user-agent"], "hamwheel-bridge/0.1.0")
            self.assertEqual(req0["headers"]["authorization"], "Bearer bridge-secret")
            self.assertEqual(req0["payload"]["device_id"], "mb-bench-01")
            self.assertEqual(req0["payload"]["fw"], "0.1.0-mb")
            self.assertEqual(req0["payload"]["seq"], 3)
            self.assertEqual(len(req0["payload"]["bins"]), 3)
            self.assertIsNone(req0["payload"]["bins"][0]["min_dt_ms"])
            self.assertEqual(req0["payload"]["bins"][1]["min_dt_ms"], 410)

            req1 = srv.requests[1]
            self.assertEqual(req1["payload"]["seq"], 6)
            self.assertEqual(len(req1["payload"]["bins"]), 2)
            self.assertIn("skipping invalid line", errs.getvalue())

    def test_bridge_does_not_ack_on_server_error(self) -> None:
        acks: list[str] = []
        errs = io.StringIO()
        with _MockBinsServer(status_code=503) as srv:
            bridge = SerialBridge(
                target=srv.url,
                device_id="mb-01",
                batch_size=1,
                ack_writer=acks.append,
                err_stream=errs,
            )
            ok = bridge.feed_line("B,1,60000,5,450")
            self.assertFalse(ok)
            self.assertEqual(acks, [])
            self.assertEqual(bridge.errors, 1)
            self.assertEqual(bridge.buffered_count, 1)
            # Backoff should be active (1s) so an immediate second flush skips HTTP.
            self.assertEqual(bridge.current_backoff_s, 1.0)
            self.assertFalse(bridge.flush())
            self.assertEqual(len(srv.requests), 1)
            # Forced flush doubles backoff (2s) on continued 503.
            self.assertFalse(bridge.flush(force=True))
            self.assertEqual(bridge.current_backoff_s, 2.0)

    def test_bridge_device_reboot_flushes_pre_reboot_and_resets_clock(self) -> None:
        acks: list[str] = []
        errs = io.StringIO()
        with _MockBinsServer() as srv:
            bridge = SerialBridge(
                target=srv.url,
                device_id="mb-reboot",
                batch_size=5,
                ack_writer=acks.append,
                err_stream=errs,
            )
            # Pre-reboot stream at uptime 300_000 ms (buffered because batch_size=5).
            self.assertTrue(bridge.feed_line("H,300000,0.1.0-old"))
            self.assertTrue(bridge.feed_line("B,10,300000,12,410"))
            self.assertEqual(bridge.buffered_count, 1)
            self.assertEqual(len(srv.requests), 0)

            # Device reboots and emits H,0,0.2.0-new (< 300_000): must flush pre-reboot bin first!
            self.assertTrue(bridge.feed_line("H,0,0.2.0-new"))
            self.assertEqual(len(srv.requests), 1)
            self.assertEqual(srv.requests[0]["payload"]["fw"], "0.1.0-old")
            self.assertGreaterEqual(srv.requests[0]["payload"]["now_ms"], 300_000)
            self.assertEqual(acks, ["ACK,10\n"])

            # Post-reboot bin at 60_000 ms must use the reset clock (~60_000), NOT >= 300_000!
            self.assertTrue(bridge.feed_line("B,1,60000,8,500"))
            self.assertTrue(bridge.flush(force=True))
            self.assertEqual(len(srv.requests), 2)
            self.assertEqual(srv.requests[1]["payload"]["fw"], "0.2.0-new")
            self.assertLess(srv.requests[1]["payload"]["now_ms"], 120_000)
            self.assertEqual(acks, ["ACK,10\n", "ACK,1\n"])

    def test_bridge_drops_422_poison_pill_without_wedging_subsequent_bins(self) -> None:
        acks: list[str] = []
        errs = io.StringIO()
        with _MockBinsServer(status_code=422) as srv:
            bridge = SerialBridge(
                target=srv.url,
                device_id="mb-422",
                batch_size=1,
                enable_backoff=False,
                ack_writer=acks.append,
                err_stream=errs,
            )
            self.assertFalse(bridge.feed_line("B,1,60000,5,450"))
            self.assertEqual(acks, [])
            self.assertEqual(bridge.buffered_count, 0)
            self.assertEqual(bridge.bins_dropped, 1)
            self.assertIn("dropping non-retryable 422", errs.getvalue())

            # Next valid bin succeeds once server returns 200.
            srv.status_code = 200
            self.assertTrue(bridge.feed_line("B,2,120000,7,400"))
            self.assertEqual(acks, ["ACK,2\n"])
            self.assertEqual(bridge.bins_acked, 1)

    def test_bridge_retains_retryable_429_and_caps_deduped_buffer(self) -> None:
        acks: list[str] = []
        errs = io.StringIO()
        with _MockBinsServer(status_code=429) as srv:
            bridge = SerialBridge(
                target=srv.url,
                device_id="mb-cap",
                batch_size=5,
                max_buffer_bins=3,
                enable_backoff=False,
                err_stream=errs,
            )
            bridge.set_ack_writer(acks.append)
            # Duplicate (seq, end_ms) is deduplicated.
            self.assertTrue(bridge.feed_line("B,1,60000,5,450"))
            self.assertTrue(bridge.feed_line("B,1,60000,5,450"))
            self.assertEqual(bridge.buffered_count, 1)
            self.assertEqual(bridge.bins_deduplicated, 1)

            # Adding 3 more distinct bins overflows max_buffer_bins=3 -> drops oldest (seq=1).
            self.assertTrue(bridge.feed_line("B,2,120000,5,450"))
            self.assertTrue(bridge.feed_line("B,3,180000,5,450"))
            self.assertTrue(bridge.feed_line("B,4,240000,5,450"))
            self.assertEqual(bridge.buffered_count, 3)
            self.assertEqual(bridge.bins_dropped, 1)

            # 429 is retryable: buffer stays intact (not dropped).
            self.assertFalse(bridge.flush(force=True))
            self.assertEqual(bridge.buffered_count, 3)

            # Recover with 200 OK -> sends seq 2, 3, 4.
            srv.status_code = 200
            self.assertTrue(bridge.flush(force=True))
            self.assertEqual(acks, ["ACK,4\n"])
            self.assertEqual(bridge.buffered_count, 0)
            self.assertEqual(len(srv.requests[-1]["payload"]["bins"]), 3)
            self.assertEqual(srv.requests[-1]["payload"]["bins"][0]["end_ms"], 120000)

    def test_post_bins_batch_catches_timeout_error_cleanly(self) -> None:
        sample = [SerialBin(seq=1, end_ms=60_000, rev=4, min_dt_ms=400)]
        with mock.patch("urllib.request.urlopen", side_effect=TimeoutError("timed out")):
            status, resp = post_bins_batch(
                target="http://127.0.0.1:9999",
                device_id="mb-timeout",
                fw="0.1.0",
                token="",
                bins=sample,
                now_ms=60_000,
                timeout_s=1.0,
            )
        self.assertEqual(status, 0)
        self.assertIn("timed out", resp["error"])

    def test_cli_rejects_non_positive_numeric_args(self) -> None:
        for bad_args in (
            ["--stdin", "--baud", "0"],
            ["--stdin", "--flush-interval-s", "-1"],
            ["--stdin", "--timeout-s", "0"],
        ):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as ctx:
                    bridge_main(bad_args)
                self.assertEqual(ctx.exception.code, 2)

    def test_sim_serial_piped_into_serial_bridge_cli(self) -> None:
        """End-to-end subprocess test: sim --mode serial -> serial_bridge.py --stdin -> mock HTTP."""
        sim_result = run_simulation(
            SimulationConfig(scenario="normal", days=1, seed=42, batch_size=60, fast=True)
        )
        # Emit first 250 bins (plus H header) to test multi-batch 120 + 120 + 10 upload.
        serial_buf = io.StringIO()
        emit_serial_lines(sim_result, stream=serial_buf, with_checksum=True)
        all_lines = serial_buf.getvalue().splitlines()
        sample_stream = "\n".join(all_lines[:251]) + "\n"  # H line + 250 B lines

        with _MockBinsServer(required_token="sim-pipe-token") as srv:
            proc = subprocess.run(
                [
                    sys.executable,
                    str(REPO_ROOT / "tools" / "serial_bridge.py"),
                    "--stdin",
                    "--target",
                    srv.url,
                    "--device-id",
                    "mb-e2e",
                    "--token",
                    "sim-pipe-token",
                    "--batch-size",
                    "120",
                ],
                input=sample_stream,
                capture_output=True,
                text=True,
                check=False,
                timeout=15,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)
            self.assertEqual(proc.stdout.splitlines(), ["ACK,120", "ACK,240", "ACK,250"])
            self.assertEqual(len(srv.requests), 3)
            self.assertEqual(sum(len(r["payload"]["bins"]) for r in srv.requests), 250)
            for req in srv.requests:
                self.assertEqual(req["headers"]["user-agent"], "hamwheel-bridge/0.1.0")
                self.assertEqual(req["headers"]["authorization"], "Bearer sim-pipe-token")
            # Regression check (QA Finding #1): H,<final_now_ms> keeps distinct reconstructed
            # wall-clock minutes across all batches instead of colliding every batch onto "now".
            self.assertGreaterEqual(srv.requests[0]["payload"]["now_ms"], 86_400_000)
            reconstructed_offsets = {
                req["payload"]["now_ms"] - b["end_ms"]
                for req in srv.requests
                for b in req["payload"]["bins"]
            }
            self.assertEqual(len(reconstructed_offsets), 250)


if __name__ == "__main__":
    unittest.main()
