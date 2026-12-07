"""HTTP and micro:bit serial transports for tools/sim."""

from __future__ import annotations

import http.client
import json
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import IO, Any, Sequence

from .faults import UploadBatch
from .scenarios import SimulationResult

MAX_PAYLOAD_BYTES: int = 32 * 1024
MAX_PULSES_PER_POST: int = 5000
USER_AGENT: str = "hamwheel-sim/0.1.0"


@dataclass(frozen=True, slots=True)
class TransportStats:
    """Summary of transmitted requests/lines."""

    mode: str
    target: str
    requests_sent: int
    items_sent: int
    accepted_reported: int
    duplicates_reported: int
    last_ack_seq: int | None


def format_serial_checksum(line: str) -> str:
    """Append NMEA-style XOR checksum (*XX) to a serial protocol line."""
    xor = 0
    for b in line.encode("ascii"):
        xor ^= b
    return f"{line}*{xor:02X}"


def build_bins_payload(
    batch: UploadBatch,
    *,
    device_id: str,
    fw_version: str,
    include_end_ts: bool = True,
) -> dict[str, Any]:
    """Build a POST /api/v1/bins JSON payload."""
    return {
        "v": 1,
        "device_id": device_id,
        "fw": fw_version,
        "seq": batch.seq,
        "now_ms": batch.now_ms,
        "bins": [b.to_api_dict(include_end_ts=include_end_ts) for b in batch.bins],
    }


def _http_post_json(
    url: str,
    payload: Any,
    *,
    token: str = "",
    timeout_s: float = 15.0,
) -> tuple[int, dict[str, Any]]:
    body = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if len(body) > MAX_PAYLOAD_BYTES and url.endswith("/api/v1/bins"):
        raise ValueError(f"POST /api/v1/bins payload exceeds 32 KB limit ({len(body)} bytes)")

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
        raise RuntimeError(f"HTTP {exc.code} from {url}: {err_body}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"Failed to connect to {url}: {exc.reason}") from exc
    except (TimeoutError, OSError, http.client.HTTPException) as exc:
        raise RuntimeError(f"HTTP transport error for {url}: {exc}") from exc

    parsed: dict[str, Any] = {}
    if raw.strip():
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                parsed = data
        except json.JSONDecodeError:
            parsed = {"raw": raw}
    return status, parsed


def send_bins(
    result: SimulationResult,
    *,
    target: str,
    token: str = "",
    timeout_s: float = 15.0,
    pace_ms: int = 0,
) -> TransportStats:
    """Upload simulated bins via POST <target>/api/v1/bins (or no-op when target=='none')."""
    if target.lower() == "none":
        total_items = sum(len(b.bins) for b in result.upload_batches)
        last_seq = result.upload_batches[-1].seq if result.upload_batches else None
        return TransportStats(
            mode="bins",
            target="none",
            requests_sent=0,
            items_sent=total_items,
            accepted_reported=0,
            duplicates_reported=0,
            last_ack_seq=last_seq,
        )

    url = f"{target.rstrip('/')}/api/v1/bins"
    requests_sent = 0
    items_sent = 0
    accepted = 0
    duplicates = 0
    last_ack_seq: int | None = None

    for idx, batch in enumerate(result.upload_batches):
        payload = build_bins_payload(
            batch,
            device_id=result.config.device_id,
            fw_version=result.config.fw_version,
            include_end_ts=True,
        )
        _, resp = _http_post_json(url, payload, token=token, timeout_s=timeout_s)
        requests_sent += 1
        items_sent += len(batch.bins)
        accepted += int(resp.get("accepted", 0))
        duplicates += int(resp.get("duplicates", 0))
        if "ack_seq" in resp:
            last_ack_seq = int(resp["ack_seq"])
        else:
            last_ack_seq = batch.seq
        if pace_ms > 0 and idx + 1 < len(result.upload_batches):
            time.sleep(pace_ms / 1000.0)

    return TransportStats(
        mode="bins",
        target=target,
        requests_sent=requests_sent,
        items_sent=items_sent,
        accepted_reported=accepted,
        duplicates_reported=duplicates,
        last_ack_seq=last_ack_seq,
    )


def _pulse_ms_to_iso_utc(base_ts: int, pulse_ms: int) -> str:
    abs_ms = base_ts * 1000 + pulse_ms
    secs, ms = divmod(abs_ms, 1000)
    dt = datetime.fromtimestamp(secs, tz=timezone.utc)
    return f"{dt.strftime('%Y-%m-%dT%H:%M:%S')}.{ms:03d}Z"


def _iter_minute_aligned_chunks(
    pulses: Sequence[int],
    *,
    base_ts: int,
    chunk_size: int,
) -> list[Sequence[int]]:
    """Split sorted pulses into chunks of <= chunk_size aligned on UTC minute boundaries."""
    if not pulses:
        return []
    max_chunk = max(1, min(MAX_PULSES_PER_POST, chunk_size))
    base_ms = base_ts * 1000

    def minute_of(t_ms: int) -> int:
        return (base_ms + t_ms) // 60_000

    chunks: list[Sequence[int]] = []
    i = 0
    n = len(pulses)
    while i < n:
        limit = min(n, i + max_chunk)
        if limit < n and minute_of(pulses[limit - 1]) == minute_of(pulses[limit]):
            target_min = minute_of(pulses[limit])
            cut = limit - 1
            while cut > i and minute_of(pulses[cut - 1]) == target_min:
                cut -= 1
            if cut > i:
                end = cut
            else:
                # Single minute exceeds chunk_size; extend to end of minute up to MAX_PULSES_PER_POST.
                ext = limit
                hard_limit = min(n, i + MAX_PULSES_PER_POST)
                while ext < hard_limit and minute_of(pulses[ext]) == target_min:
                    ext += 1
                end = ext
        else:
            end = limit
        chunks.append(pulses[i:end])
        i = end
    return chunks


def send_pulses(
    result: SimulationResult,
    *,
    target: str,
    token: str = "",
    chunk_size: int = 1000,
    timeout_s: float = 15.0,
) -> TransportStats:
    """Upload raw simulated pulses via POST <target>/api/v1/pulses."""
    if target.lower() == "none":
        return TransportStats(
            mode="pulses",
            target="none",
            requests_sent=0,
            items_sent=len(result.raw_pulses_ms),
            accepted_reported=0,
            duplicates_reported=0,
            last_ack_seq=None,
        )

    url = f"{target.rstrip('/')}/api/v1/pulses"
    requests_sent = 0
    items_sent = 0
    accepted = 0
    device_id = result.config.device_id

    for part in _iter_minute_aligned_chunks(
        result.raw_pulses_ms,
        base_ts=result.base_ts,
        chunk_size=chunk_size,
    ):
        payload = [
            {"device_id": device_id, "t": _pulse_ms_to_iso_utc(result.base_ts, t_ms)}
            for t_ms in part
        ]
        _, resp = _http_post_json(url, payload, token=token, timeout_s=timeout_s)
        requests_sent += 1
        items_sent += len(part)
        accepted += int(resp.get("pulses_processed", len(part)))

    return TransportStats(
        mode="pulses",
        target=target,
        requests_sent=requests_sent,
        items_sent=items_sent,
        accepted_reported=accepted,
        duplicates_reported=0,
        last_ack_seq=None,
    )


def emit_serial_lines(
    result: SimulationResult,
    *,
    stream: IO[str] | None = None,
    with_checksum: bool = False,
) -> TransportStats:
    """Write micro:bit serial protocol lines (H,... and B,...) to stream (stdout by default)."""
    out = stream if stream is not None else sys.stdout
    # Advertise the latest uptime in H,<now_ms>,<fw> so batched fast replays keep
    # distinct historical timestamps instead of collapsing every batch onto "now".
    final_now_ms = result.upload_batches[-1].now_ms if result.upload_batches else 0
    header = f"H,{final_now_ms},{result.config.fw_version}"
    if with_checksum:
        header = format_serial_checksum(header)
    out.write(header + "\n")

    lines_written = 0
    last_seq: int | None = None
    for batch in result.upload_batches:
        for b in batch.bins:
            min_dt_str = "-" if b.min_dt_ms is None else str(b.min_dt_ms)
            line = f"B,{b.seq},{b.end_ms},{b.rev},{min_dt_str}"
            if with_checksum:
                line = format_serial_checksum(line)
            out.write(line + "\n")
            lines_written += 1
            last_seq = b.seq
    out.flush()

    return TransportStats(
        mode="serial",
        target="stdout",
        requests_sent=1,
        items_sent=lines_written,
        accepted_reported=lines_written,
        duplicates_reported=result.duplicate_bins_sent,
        last_ack_seq=last_seq,
    )
