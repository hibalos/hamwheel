#!/usr/bin/env python3
"""USB serial / stdin bridge forwarding micro:bit bin lines to POST /api/v1/bins.

Protocol (115200 8N1 or --stdin):
- Device -> Bridge:
    H,<now_ms>,<fw>[*XX]
    B,<seq>,<end_ms>,<rev>,<min_dt_ms>[*XX]   ('-' or '0' for null min_dt_ms)
- Bridge -> Device:
    ACK,<seq>                                 (written after HTTP 200 OK)

Pure Python 3.11+ standard library in `--stdin` mode.
Optional `pyserial` is imported ONLY when opening a real serial device (`--port`).
"""

from __future__ import annotations

import argparse
import http.client
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable, IO, Sequence

USER_AGENT: str = "hamwheel-bridge/0.1.0"
MAX_BATCH_BINS: int = 120
MAX_BUFFER_BINS: int = 1440
MAX_PAYLOAD_BYTES: int = 32 * 1024
MAX_SERIAL_LINE_BYTES: int = 512
BACKOFF_INITIAL_S: float = 1.0
BACKOFF_MAX_S: float = 60.0
_HEX_DIGITS: frozenset[str] = frozenset("0123456789abcdefABCDEF")


@dataclass(frozen=True, slots=True)
class SerialHello:
    """Parsed `H,<now_ms>,<fw>` startup/heartbeat line."""

    now_ms: int
    fw: str


@dataclass(frozen=True, slots=True)
class SerialBin:
    """Parsed `B,<seq>,<end_ms>,<rev>,<min_dt_ms>` telemetry bin line."""

    seq: int
    end_ms: int
    rev: int
    min_dt_ms: int | None

    def to_api_dict(self) -> dict[str, int | None]:
        return {
            "end_ms": self.end_ms,
            "rev": self.rev,
            "min_dt_ms": self.min_dt_ms,
        }


def compute_checksum(body: str) -> str:
    """Compute two-character uppercase hex XOR checksum over ASCII payload."""
    xor = 0
    for byte in body.encode("ascii"):
        xor ^= byte
    return f"{xor:02X}"


def strip_and_verify_checksum(raw_line: str) -> str:
    """Verify optional `*XX` checksum and return the payload body.

    Raises ValueError if a checksum marker is present but malformed or mismatched.
    """
    line = raw_line.strip()
    if "*" not in line:
        return line
    body, checksum_raw = line.rsplit("*", 1)
    if len(checksum_raw) != 2 or any(ch not in _HEX_DIGITS for ch in checksum_raw):
        raise ValueError(f"Malformed checksum in line: {raw_line!r}")
    checksum = checksum_raw.upper()
    expected = compute_checksum(body)
    if checksum != expected:
        raise ValueError(
            f"Checksum mismatch: got *{checksum}, expected *{expected} for {body!r}"
        )
    return body


def parse_serial_line(raw_line: str) -> SerialHello | SerialBin | None:
    """Parse one line from micro:bit serial stream.

    Returns:
      - SerialHello for `H,<now_ms>,<fw>`
      - SerialBin for `B,<seq>,<end_ms>,<rev>,<min_dt_ms>`
      - None for empty or comment (`#...`) lines.

    Raises ValueError on checksum mismatch or malformed protocol fields.
    """
    stripped = raw_line.strip()
    if not stripped or stripped.startswith("#"):
        return None

    body = strip_and_verify_checksum(stripped)
    parts = [p.strip() for p in body.split(",")]
    kind = parts[0]

    if kind == "H":
        if len(parts) != 3:
            raise ValueError(f"Expected 3 fields in H line, got {len(parts)}: {body!r}")
        now_ms = int(parts[1])
        if now_ms < 0:
            raise ValueError(f"H now_ms must be >= 0, got {now_ms}")
        fw = parts[2] or "0.1.0-microbit"
        return SerialHello(now_ms=now_ms, fw=fw)

    if kind == "B":
        if len(parts) != 5:
            raise ValueError(f"Expected 5 fields in B line, got {len(parts)}: {body!r}")
        seq = int(parts[1])
        end_ms = int(parts[2])
        rev = int(parts[3])
        if seq < 0 or end_ms < 0 or rev < 0:
            raise ValueError(f"Negative values not allowed in B line: {body!r}")
        raw_min_dt = parts[4]
        if raw_min_dt in ("-", "", "null", "NULL", "None", "0"):
            min_dt_ms: int | None = None
        else:
            min_dt_ms = int(raw_min_dt)
            if not 1 <= min_dt_ms <= 60_000:
                raise ValueError(f"min_dt_ms out of range 1..60000: {min_dt_ms}")
        if rev == 0 and min_dt_ms is not None:
            raise ValueError(f"min_dt_ms must be null when rev is 0: {body!r}")
        return SerialBin(seq=seq, end_ms=end_ms, rev=rev, min_dt_ms=min_dt_ms)

    raise ValueError(f"Unknown serial record type {kind!r} in line: {body!r}")


def post_bins_batch(
    *,
    target: str,
    device_id: str,
    fw: str,
    token: str,
    bins: Sequence[SerialBin],
    now_ms: int,
    timeout_s: float = 10.0,
) -> tuple[int, dict[str, Any]]:
    """POST a batch of up to 120 bins to `<target>/api/v1/bins`."""
    if not bins:
        raise ValueError("Cannot POST an empty bin batch")
    if len(bins) > MAX_BATCH_BINS:
        raise ValueError(f"Batch exceeds max {MAX_BATCH_BINS} bins ({len(bins)})")

    payload = {
        "v": 1,
        "device_id": device_id,
        "fw": fw,
        "seq": bins[-1].seq,
        "now_ms": max(now_ms, max(b.end_ms for b in bins)),
        "bins": [b.to_api_dict() for b in bins],
    }
    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if len(body) > MAX_PAYLOAD_BYTES:
        raise ValueError(f"Payload exceeds 32 KB limit ({len(body)} bytes)")

    url = f"{target.rstrip('/')}/api/v1/bins"
    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"

    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            status = resp.status
            raw = resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        try:
            err_body = exc.read().decode("utf-8", errors="replace")
        finally:
            exc.close()
        return exc.code, {"error": err_body}
    except urllib.error.URLError as exc:
        return 0, {"error": str(exc.reason)}
    except (TimeoutError, OSError, http.client.HTTPException) as exc:
        return 0, {"error": str(exc)}

    parsed: dict[str, Any] = {}
    if raw.strip():
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                parsed = data
        except json.JSONDecodeError:
            parsed = {"raw": raw}
    return status, parsed


class SerialBridge:
    """Stateful micro:bit line reader, batcher, HTTP uploader, and ACK emitter."""

    def __init__(
        self,
        *,
        target: str,
        device_id: str,
        token: str = "",
        fw: str = "0.1.0-microbit",
        batch_size: int = 1,
        timeout_s: float = 10.0,
        max_buffer_bins: int = MAX_BUFFER_BINS,
        enable_backoff: bool = True,
        ack_writer: Callable[[str], None] | None = None,
        err_stream: IO[str] | None = None,
    ) -> None:
        if not 1 <= batch_size <= MAX_BATCH_BINS:
            raise ValueError(f"batch_size must be in 1..{MAX_BATCH_BINS}, got {batch_size}")
        if not math.isfinite(timeout_s) or timeout_s <= 0:
            raise ValueError(f"timeout_s must be > 0, got {timeout_s}")
        if max_buffer_bins < 1:
            raise ValueError(f"max_buffer_bins must be >= 1, got {max_buffer_bins}")
        self.target = target
        self.device_id = device_id
        self.token = token
        self.fw = fw
        self.batch_size = batch_size
        self.timeout_s = timeout_s
        self._max_buffer_bins = max_buffer_bins
        self._enable_backoff = enable_backoff
        self._ack_writer = ack_writer or (lambda s: (sys.stdout.write(s), sys.stdout.flush()))
        self._err = err_stream if err_stream is not None else sys.stderr

        self._buffer: list[SerialBin] = []
        self._buffer_keys: set[tuple[int, int]] = set()
        self._last_now_ms: int = 0
        self._now_anchor_mono: float | None = None
        self._consecutive_failures: int = 0
        self._next_flush_mono: float = 0.0
        self.batches_sent: int = 0
        self.bins_acked: int = 0
        self.bins_dropped: int = 0
        self.bins_deduplicated: int = 0
        self.errors: int = 0

    def set_ack_writer(self, ack_writer: Callable[[str], None]) -> None:
        """Set the callable used to emit `ACK,<seq>\\n` back to the serial device."""
        self._ack_writer = ack_writer

    @property
    def buffered_count(self) -> int:
        return len(self._buffer)

    @property
    def current_backoff_s(self) -> float:
        if self._consecutive_failures <= 0:
            return 0.0
        return min(BACKOFF_MAX_S, BACKOFF_INITIAL_S * (2 ** (self._consecutive_failures - 1)))

    def _enqueue_bin(self, record: SerialBin) -> None:
        key = (record.seq, record.end_ms)
        if key in self._buffer_keys:
            self.bins_deduplicated += 1
            return
        if len(self._buffer) >= self._max_buffer_bins:
            dropped = self._buffer.pop(0)
            self._buffer_keys.discard((dropped.seq, dropped.end_ms))
            self.bins_dropped += 1
            self._err.write(
                f"[bridge] buffer full ({self._max_buffer_bins} bins); "
                f"dropping oldest bin seq={dropped.seq} end_ms={dropped.end_ms}\n"
            )
        self._buffer.append(record)
        self._buffer_keys.add(key)

    def _pop_chunk(self, count: int) -> None:
        removed = self._buffer[:count]
        del self._buffer[:count]
        for b in removed:
            self._buffer_keys.discard((b.seq, b.end_ms))

    def feed_line(self, raw_line: str) -> bool:
        """Process one incoming serial line; flush automatically when batch_size is reached.

        Returns True if processed (or ignored cleanly), False if an HTTP flush failed.
        """
        try:
            record = parse_serial_line(raw_line)
        except ValueError as exc:
            self._err.write(f"[bridge] skipping invalid line: {exc}\n")
            return True

        if record is None:
            return True

        if isinstance(record, SerialHello):
            flushed_ok = True
            if record.now_ms < self._last_now_ms:
                # Device reboot detected: flush pre-reboot buffered bins before resetting clock anchor.
                if self._buffer:
                    flushed_ok = self.flush(force=True)
                self.fw = record.fw
                self._last_now_ms = record.now_ms
                self._now_anchor_mono = time.monotonic()
            else:
                self.fw = record.fw
                self._last_now_ms = record.now_ms
                self._now_anchor_mono = time.monotonic()
            return flushed_ok

        self._enqueue_bin(record)
        if record.end_ms > self._last_now_ms:
            self._last_now_ms = record.end_ms
            self._now_anchor_mono = time.monotonic()
        if len(self._buffer) >= self.batch_size:
            return self.flush()
        return True

    def flush(self, *, force: bool = False) -> bool:
        """Flush buffered bins in chunks of <= batch_size and emit `ACK,<seq>` on 200 OK."""
        if not self._buffer:
            return True

        if self._enable_backoff and not force and time.monotonic() < self._next_flush_mono:
            return False

        all_ok = True
        while self._buffer:
            chunk = self._buffer[: self.batch_size]
            elapsed_ms = (
                int((time.monotonic() - self._now_anchor_mono) * 1000)
                if self._now_anchor_mono is not None
                else 0
            )
            now_ms = max(self._last_now_ms + max(0, elapsed_ms), max(b.end_ms for b in chunk))
            status, resp = post_bins_batch(
                target=self.target,
                device_id=self.device_id,
                fw=self.fw,
                token=self.token,
                bins=chunk,
                now_ms=now_ms,
                timeout_s=self.timeout_s,
            )
            if status == 200:
                ack_seq = int(resp.get("ack_seq", chunk[-1].seq))
                self._ack_writer(f"ACK,{ack_seq}\n")
                self._pop_chunk(len(chunk))
                self.batches_sent += 1
                self.bins_acked += len(chunk)
                self._consecutive_failures = 0
                self._next_flush_mono = 0.0
            elif 400 <= status < 500 and status not in (408, 429):
                self.errors += 1
                self.bins_dropped += len(chunk)
                all_ok = False
                self._err.write(
                    f"[bridge] dropping non-retryable {status} batch "
                    f"(count={len(chunk)}, seq={chunk[-1].seq}): {resp}\n"
                )
                self._pop_chunk(len(chunk))
            else:
                self.errors += 1
                all_ok = False
                self._consecutive_failures += 1
                delay_s = self.current_backoff_s
                if self._enable_backoff:
                    self._next_flush_mono = time.monotonic() + delay_s
                self._err.write(
                    f"[bridge] upload failed (status={status}, seq={chunk[-1].seq}, "
                    f"backoff={delay_s:.0f}s): {resp}\n"
                )
                break
        return all_ok


def build_parser() -> argparse.ArgumentParser:
    default_target = os.environ.get("HAMWHEEL_TARGET", "http://127.0.0.1:5173")
    default_token = os.environ.get("HAMWHEEL_DEVICE_TOKEN", "")

    parser = argparse.ArgumentParser(
        prog="serial_bridge.py",
        description=(
            "Forward micro:bit USB serial telemetry lines (H,... / B,...) to "
            "POST /api/v1/bins and write ACK,<seq> on HTTP 200 OK."
        ),
    )
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument(
        "--port",
        help="Serial port path (e.g. /dev/ttyACM0, COM3). Requires optional pyserial package.",
    )
    src.add_argument(
        "--stdin",
        action="store_true",
        help="Read serial protocol lines from stdin and write ACK,<seq> to stdout (stdlib only).",
    )
    parser.add_argument(
        "--baud",
        type=int,
        default=115200,
        help="Serial baud rate when using --port (default: %(default)s)",
    )
    parser.add_argument(
        "--target",
        default=default_target,
        help="Backend base URL (default: %(default)s)",
    )
    parser.add_argument(
        "--device-id",
        default="microbit-01",
        help="Device identifier reported in POST /api/v1/bins (default: %(default)s)",
    )
    parser.add_argument(
        "--token",
        default=default_token,
        help="Device Bearer token (default: $HAMWHEEL_DEVICE_TOKEN)",
    )
    parser.add_argument(
        "--fw",
        default="0.1.0-microbit",
        help="Default firmware string until overridden by an H,<now_ms>,<fw> line",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=1,
        help="Number of bins per HTTP POST batch, 1..120 (default: %(default)s)",
    )
    parser.add_argument(
        "--flush-interval-s",
        type=float,
        default=2.0,
        help="Flush buffered bins after this idle period in --port mode (default: %(default)s)",
    )
    parser.add_argument(
        "--timeout-s",
        type=float,
        default=10.0,
        help="HTTP request timeout in seconds (default: %(default)s)",
    )
    return parser


def _run_stdin(bridge: SerialBridge, stream: IO[str] = sys.stdin) -> int:
    ok = True
    for line in stream:
        if not bridge.feed_line(line):
            ok = False
    if not bridge.flush(force=True):
        ok = False
    return 0 if ok else 1


def _run_serial_port(
    bridge: SerialBridge,
    *,
    port: str,
    baud: int,
    flush_interval_s: float,
) -> int:
    try:
        import serial  # type: ignore[import-not-found]
    except ImportError:
        sys.stderr.write(
            "error: pyserial is required only for --port mode. "
            "Install it with `pip install pyserial`, or use --stdin with stdlib only.\n"
        )
        return 2

    try:
        with serial.Serial(port, baudrate=baud, timeout=0.5) as ser:
            bridge.set_ack_writer(lambda text: (ser.write(text.encode("ascii")), ser.flush()))
            rx_buf = bytearray()
            discard_until_nl = False
            last_activity = time.monotonic()
            try:
                while True:
                    raw = ser.read(ser.in_waiting or 1)
                    if raw:
                        last_activity = time.monotonic()
                        for byte in raw:
                            if byte == 0x0A:  # '\n'
                                if discard_until_nl:
                                    discard_until_nl = False
                                    rx_buf.clear()
                                else:
                                    line = rx_buf.decode("ascii", errors="replace")
                                    rx_buf.clear()
                                    bridge.feed_line(line)
                            elif not discard_until_nl:
                                if len(rx_buf) >= MAX_SERIAL_LINE_BYTES:
                                    sys.stderr.write(
                                        f"[bridge] dropping oversized serial line (> {MAX_SERIAL_LINE_BYTES} bytes)\n"
                                    )
                                    rx_buf.clear()
                                    discard_until_nl = True
                                else:
                                    rx_buf.append(byte)
                    elif time.monotonic() - last_activity >= flush_interval_s:
                        bridge.flush()
                        last_activity = time.monotonic()
            except KeyboardInterrupt:
                bridge.flush(force=True)
                return 0
    except serial.SerialException as exc:
        sys.stderr.write(f"error: serial port failure on {port}: {exc}\n")
        return 1


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if not 1 <= args.batch_size <= MAX_BATCH_BINS:
        parser.error(f"--batch-size must be in 1..{MAX_BATCH_BINS}")
    if args.baud <= 0:
        parser.error("--baud must be > 0")
    if not math.isfinite(args.flush_interval_s) or args.flush_interval_s <= 0:
        parser.error("--flush-interval-s must be > 0")
    if not math.isfinite(args.timeout_s) or args.timeout_s <= 0:
        parser.error("--timeout-s must be > 0")

    bridge = SerialBridge(
        target=args.target,
        device_id=args.device_id,
        token=args.token,
        fw=args.fw,
        batch_size=args.batch_size,
        timeout_s=args.timeout_s,
        enable_backoff=not args.stdin,
    )

    if args.stdin:
        return _run_stdin(bridge)
    return _run_serial_port(
        bridge,
        port=args.port,
        baud=args.baud,
        flush_interval_s=args.flush_interval_s,
    )


if __name__ == "__main__":
    raise SystemExit(main())
