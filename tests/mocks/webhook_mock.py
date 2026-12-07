#!/usr/bin/env python3
"""Lightweight stdlib HTTP mock webhook receiver for hamwheel testing.

Logs received HTTP method, path, headers, and JSON/raw body to stdout and/or
a JSONL log file. Supports `--delay-ms` and `--status` to test the backend's
8-second timeout and webhook retry queue behavior.

Management endpoints (useful in E2E tests):
  - GET  /_health   -> 200 {"ok": true}
  - GET  /_requests -> 200 JSON array of captured webhook requests
  - DELETE /_requests -> 200 {"cleared": true}
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import sys
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Sequence


def verify_webhook_signature(
    secret: str,
    timestamp_header: str | None,
    signature_header: str | None,
    raw_body: bytes,
    *,
    now_sec: int | None = None,
    tolerance_sec: int = 300,
) -> bool:
    """Verify X-Hamwheel-Timestamp and X-Hamwheel-Signature (sha256=<hex>) over raw UTF-8 bytes."""
    if timestamp_header is None or signature_header is None:
        return False

    ts_str = timestamp_header.strip()
    if len(ts_str) > 20 or not re.fullmatch(r"[0-9]+", ts_str):
        return False

    try:
        ts_int = int(ts_str)
    except ValueError:
        return False
    current_sec = int(time.time()) if now_sec is None else int(now_sec)
    if abs(current_sec - ts_int) > tolerance_sec:
        return False

    sig_str = signature_header.strip()
    if not re.fullmatch(r"sha256=[0-9a-f]{64}", sig_str):
        return False

    signed_payload = f"{ts_str}.".encode("utf-8") + raw_body
    expected_hex = hmac.new(secret.encode("utf-8"), signed_payload, hashlib.sha256).hexdigest()
    return hmac.compare_digest(f"sha256={expected_hex}", sig_str)


class WebhookMockServer:
    """Reusable threaded mock webhook receiver (usable as a context manager)."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 0,
        status: int = 200,
        delay_ms: int = 0,
        log_file: Path | None = None,
        quiet: bool = True,
        verify_secret: str | None = None,
        verify_tolerance_sec: int = 300,
    ) -> None:
        self.host = host
        self.port = port
        self.status = status
        self.delay_ms = delay_ms
        self.log_file = log_file
        self.quiet = quiet
        if verify_secret is not None:
            if verify_secret.strip() == "":
                raise ValueError("verify_secret must be non-empty and cannot be whitespace-only")
            self.verify_secret: str | None = verify_secret
        else:
            self.verify_secret = None
        self.verify_tolerance_sec = max(0, int(verify_tolerance_sec))

        self._lock = threading.Lock()
        self.requests: list[dict[str, Any]] = []
        self._server = self._build_server()
        self.port = int(self._server.server_address[1])
        self._thread: threading.Thread | None = None

    @property
    def url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def _record(self, entry: dict[str, Any]) -> None:
        with self._lock:
            self.requests.append(entry)
            if self.log_file is not None:
                self.log_file.parent.mkdir(parents=True, exist_ok=True)
                with self.log_file.open("a", encoding="utf-8", newline="\n") as fh:
                    fh.write(json.dumps(entry, sort_keys=True) + "\n")
        if not self.quiet:
            sys.stdout.write(json.dumps(entry, sort_keys=True) + "\n")
            sys.stdout.flush()

    def _build_server(self) -> ThreadingHTTPServer:
        parent = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _send_json(self, code: int, payload: Any) -> None:
                data = json.dumps(payload, sort_keys=True).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/_health":
                    self._send_json(200, {"ok": True})
                    return
                if self.path == "/_requests":
                    with parent._lock:
                        snapshot = list(parent.requests)
                    self._send_json(200, snapshot)
                    return
                self._handle_webhook()

            def do_DELETE(self) -> None:  # noqa: N802
                if self.path == "/_requests":
                    with parent._lock:
                        parent.requests.clear()
                    self._send_json(200, {"cleared": True})
                    return
                self._handle_webhook()

            def do_POST(self) -> None:  # noqa: N802
                self._handle_webhook()

            def do_PUT(self) -> None:  # noqa: N802
                self._handle_webhook()

            def _handle_webhook(self) -> None:
                try:
                    length = max(0, int(self.headers.get("Content-Length", "0")))
                except ValueError:
                    self._send_json(400, {"ok": False, "error": "Invalid Content-Length header"})
                    return
                raw_bytes = self.rfile.read(length) if length > 0 else b""
                sig_valid: bool | None = None
                if parent.verify_secret is not None:
                    sig_valid = verify_webhook_signature(
                        parent.verify_secret,
                        self.headers.get("X-Hamwheel-Timestamp"),
                        self.headers.get("X-Hamwheel-Signature"),
                        raw_bytes,
                        tolerance_sec=parent.verify_tolerance_sec,
                    )

                raw_text = raw_bytes.decode("utf-8", errors="replace")
                parsed_json: Any = None
                if raw_text.strip():
                    try:
                        parsed_json = json.loads(raw_text)
                    except json.JSONDecodeError:
                        parsed_json = None

                if parent.delay_ms > 0:
                    time.sleep(parent.delay_ms / 1000.0)

                if sig_valid is False:
                    response_status = 401
                    response_payload: dict[str, Any] = {"ok": False, "error": "invalid_signature"}
                else:
                    response_status = parent.status
                    response_payload = {"ok": 200 <= parent.status < 300, "received": True}

                entry = {
                    "timestamp": datetime.now(tz=timezone.utc).isoformat(),
                    "method": self.command,
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body_raw": raw_text,
                    "body_json": parsed_json,
                    "status_returned": response_status,
                    "signature_valid": sig_valid,
                }
                parent._record(entry)
                self._send_json(response_status, response_payload)

        return ThreadingHTTPServer((self.host, self.port), Handler)

    def start(self) -> None:
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def serve_forever(self) -> None:
        try:
            self._server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            self.stop()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=5.0)
            self._thread = None

    def __enter__(self) -> WebhookMockServer:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


def _non_blank_secret(value: str) -> str:
    if value.strip() == "":
        raise argparse.ArgumentTypeError("must be non-empty and cannot be whitespace-only")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="webhook_mock.py",
        description="Lightweight stdlib mock webhook receiver for hamwheel.",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: %(default)s)")
    parser.add_argument("--port", type=int, default=9000, help="Bind port (default: %(default)s)")
    parser.add_argument(
        "--status",
        type=int,
        default=200,
        help="HTTP status code to return for webhook deliveries (default: %(default)s)",
    )
    parser.add_argument(
        "--delay-ms",
        type=int,
        default=0,
        help="Artificial response delay in milliseconds for timeout testing (default: %(default)s)",
    )
    parser.add_argument(
        "--log-file",
        type=Path,
        default=None,
        help="Optional JSONL file to append received webhook records",
    )
    parser.add_argument(
        "--quiet",
        action="store_true",
        help="Do not print received requests to stdout",
    )
    parser.add_argument(
        "--verify-secret",
        type=_non_blank_secret,
        default=None,
        help="Optional HMAC-SHA256 signing secret to verify X-Hamwheel-Signature (default: off)",
    )
    parser.add_argument(
        "--verify-tolerance-sec",
        type=int,
        default=300,
        help="Maximum allowed clock skew in seconds for X-Hamwheel-Timestamp (default: %(default)s)",
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    server = WebhookMockServer(
        host=args.host,
        port=args.port,
        status=args.status,
        delay_ms=args.delay_ms,
        log_file=args.log_file,
        quiet=args.quiet,
        verify_secret=args.verify_secret,
        verify_tolerance_sec=args.verify_tolerance_sec,
    )
    sys.stderr.write(
        f"hamwheel webhook mock listening on {server.url} "
        f"(status={args.status}, delay_ms={args.delay_ms}, "
        f"verify_hmac={'on' if server.verify_secret is not None else 'off'})\n"
    )
    sys.stderr.flush()
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
