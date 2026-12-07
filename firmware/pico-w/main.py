"""Hamwheel telemetry firmware for Raspberry Pi Pico 2 WH (MicroPython).

Reads active-low wheel pulses on GP15 (PULL_UP), debounces and aggregates
1-minute bins into a static 22.5 KiB ring buffer (1,440 bins = 24 hours),
and uploads batches over verified HTTPS (ssl.CERT_REQUIRED) with exponential
backoff and safe ack_seq popping.
"""

import array
import gc
import json
import network
import ntptime
import socket
import ssl
import struct
import time
import urandom
from machine import Pin, disable_irq, enable_irq

FW_VERSION = "0.1.0"
USER_AGENT = "hamwheel-device/" + FW_VERSION + " (pico-w)"

SENSOR_PIN_NUM = 15
DEBOUNCE_MS = 15
WINDOW_MS = 60000
MAX_VALID_DT_MS = 60000
RING_CAPACITY = 1440  # 24 hours * 16 bytes = 23,040 bytes (22.5 KiB)
RECORD_FMT = "<QIHH"  # end_ms:u64, seq:u32, rev:u16, min_dt_ms:u16
RECORD_SIZE = 16
MAX_BATCH_BINS = 120
BACKOFF_BASE_MS = 5000
BACKOFF_MAX_MS = 300000
HTTP_TIMEOUT_S = 10
MAX_HTTP_RESP_BYTES = 4096

# Fixed-size IRQ timestamp ring + pre-allocated drain buffer
# (zero heap allocation inside IRQ handler or disable_irq critical section).
IRQ_QUEUE_SIZE = 256
_irq_ticks = array.array("I", [0] * IRQ_QUEUE_SIZE)
_irq_drain_buf = array.array("I", [0] * IRQ_QUEUE_SIZE)
_irq_head = 0
_irq_tail = 0
_irq_has_last = False
_irq_last_tick = 0


def _sensor_irq(_pin):
    global _irq_tail, _irq_has_last, _irq_last_tick
    now = time.ticks_ms()
    if _irq_has_last:
        dt = time.ticks_diff(now, _irq_last_tick)
        if 0 <= dt < DEBOUNCE_MS:
            return
    next_tail = (_irq_tail + 1) % IRQ_QUEUE_SIZE
    if next_tail != _irq_head:
        _irq_ticks[_irq_tail] = now
        _irq_tail = next_tail
        _irq_last_tick = now
        _irq_has_last = True


def drain_irq_ticks():
    """Atomically drain queued ticks_ms timestamps into _irq_drain_buf.

    Returns the number of drained samples available in _irq_drain_buf[:count].
    """
    global _irq_head
    count = 0
    state = disable_irq()
    try:
        while _irq_head != _irq_tail and count < IRQ_QUEUE_SIZE:
            _irq_drain_buf[count] = _irq_ticks[_irq_head]
            _irq_head = (_irq_head + 1) % IRQ_QUEUE_SIZE
            count += 1
    finally:
        enable_irq(state)
    return count


class MonotonicClock:
    """Wrap-safe monotonic millisecond clock backed by time.ticks_ms()."""

    def __init__(self):
        self._last_ticks = time.ticks_ms()
        self._accum_ms = 0

    def now_ms(self):
        cur = time.ticks_ms()
        delta = time.ticks_diff(cur, self._last_ticks)
        if delta > 0:
            self._accum_ms += delta
            self._last_ticks = cur
        return self._accum_ms

    def resolve_tick_ms(self, sample_ticks):
        """Map a recent ticks_ms() IRQ sample onto the monotonic timeline."""
        now = self.now_ms()
        age = time.ticks_diff(self._last_ticks, sample_ticks)
        if age < 0:
            age = 0
        ts = now - age
        return ts if ts >= 0 else 0


class BinRingCore:
    """Debouncing, 60s window binning, static 22.5 KiB ring buffer, and backoff."""

    def __init__(self):
        self._buf = bytearray(RING_CAPACITY * RECORD_SIZE)
        self._head = 0
        self._count = 0

        self._bin_start_ms = 0
        self._bin_end_ms = WINDOW_MS
        self._rev = 0
        self._min_dt_ms = 0

        self._has_last_pulse = False
        self._last_pulse_ms = 0

        self._next_seq = 1
        self._in_flight_end_seq = 0
        self._dropped_bins = 0

        self._failures = 0
        self._next_retry_ms = 0

    def _alloc_seq(self):
        seq = self._next_seq
        self._next_seq += 1
        if self._next_seq > 0xFFFFFFFF:
            self._next_seq = 1
        return seq

    def _push_bin(self, end_ms, seq, rev, min_dt_ms):
        if self._count == RING_CAPACITY:
            slot = self._head
            self._head = (self._head + 1) % RING_CAPACITY
            self._dropped_bins += 1
        else:
            slot = (self._head + self._count) % RING_CAPACITY
            self._count += 1
        struct.pack_into(RECORD_FMT, self._buf, slot * RECORD_SIZE, end_ms, seq, rev, min_dt_ms)

    def tick(self, now_ms):
        finalized = 0
        while now_ms >= self._bin_end_ms:
            self._push_bin(self._bin_end_ms, self._alloc_seq(), self._rev, self._min_dt_ms)
            finalized += 1
            self._bin_start_ms = self._bin_end_ms
            self._bin_end_ms += WINDOW_MS
            self._rev = 0
            self._min_dt_ms = 0
        return finalized

    def on_pulse(self, pulse_ms):
        if pulse_ms < self._bin_start_ms:
            return False
        if self._has_last_pulse:
            if pulse_ms < self._last_pulse_ms:
                return False
            dt = pulse_ms - self._last_pulse_ms
            if dt < DEBOUNCE_MS:
                return False

        self.tick(pulse_ms)

        if self._has_last_pulse:
            dt = pulse_ms - self._last_pulse_ms
            if DEBOUNCE_MS <= dt <= MAX_VALID_DT_MS:
                if self._min_dt_ms == 0 or dt < self._min_dt_ms:
                    self._min_dt_ms = dt

        if self._rev < 0xFFFF:
            self._rev += 1
        self._last_pulse_ms = pulse_ms
        self._has_last_pulse = True
        return True

    def buffered_count(self):
        return self._count

    def peek_batch(self, max_bins=MAX_BATCH_BINS):
        if self._count == 0 or max_bins <= 0:
            self._in_flight_end_seq = 0
            return []
        limit = min(self._count, max_bins, MAX_BATCH_BINS)
        batch = []
        for i in range(limit):
            slot = (self._head + i) % RING_CAPACITY
            end_ms, seq, rev, min_dt_ms = struct.unpack_from(
                RECORD_FMT, self._buf, slot * RECORD_SIZE
            )
            batch.append((end_ms, seq, rev, min_dt_ms))
        self._in_flight_end_seq = batch[-1][1]
        return batch

    def ack(self, ack_seq):
        if ack_seq <= 0 or self._in_flight_end_seq == 0 or ack_seq > self._in_flight_end_seq:
            return 0
        popped = 0
        while self._count > 0:
            slot = self._head
            _, seq, _, _ = struct.unpack_from(RECORD_FMT, self._buf, slot * RECORD_SIZE)
            if seq <= ack_seq:
                self._head = (self._head + 1) % RING_CAPACITY
                self._count -= 1
                popped += 1
            else:
                break
        if ack_seq == self._in_flight_end_seq or self._count == 0:
            self._in_flight_end_seq = 0
        return popped

    def on_upload_success(self):
        self._failures = 0
        self._next_retry_ms = 0

    def on_upload_failure(self, now_ms):
        self._failures += 1
        shift = min(self._failures - 1, 6)
        base = min(BACKOFF_BASE_MS << shift, BACKOFF_MAX_MS)
        jitter_pct = (urandom.getrandbits(8) % 21) - 10  # -10%..+10%
        delay = base + (base * jitter_pct) // 100
        if delay < 1000:
            delay = 1000
        elif delay > BACKOFF_MAX_MS:
            delay = BACKOFF_MAX_MS
        self._next_retry_ms = now_ms + delay
        return delay

    def can_retry(self, now_ms):
        return self._failures == 0 or now_ms >= self._next_retry_ms


def load_config(path="config.json"):
    with open(path, "r") as f:
        cfg = json.load(f)
    for key in ("wifi_ssid", "endpoint_url", "device_id", "device_token"):
        if not cfg.get(key):
            raise ValueError("Missing required config field: " + key)
    return cfg


def parse_url(url):
    if url.startswith("https://"):
        scheme = "https"
        rest = url[8:]
        default_port = 443
    elif url.startswith("http://"):
        scheme = "http"
        rest = url[7:]
        default_port = 80
    else:
        raise ValueError("endpoint_url must start with https:// or http://")

    slash = rest.find("/")
    if slash == -1:
        host_port = rest
        path = "/"
    else:
        host_port = rest[:slash]
        path = rest[slash:]

    colon = host_port.find(":")
    if colon == -1:
        host = host_port
        port = default_port
    else:
        host = host_port[:colon]
        port = int(host_port[colon + 1 :])

    return scheme, host, port, path


def load_ca_bytes(ca_path):
    with open(ca_path, "rb") as f:
        return f.read()


def wrap_tls_strict(sock, host, ca_bytes):
    """Wrap socket with TLS and strict certificate verification (ssl.CERT_REQUIRED)."""
    if hasattr(ssl, "SSLContext"):
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.verify_mode = ssl.CERT_REQUIRED
        ctx.load_verify_locations(cadata=ca_bytes)
        return ctx.wrap_socket(sock, server_hostname=host)
    return ssl.wrap_socket(
        sock,
        server_hostname=host,
        cert_reqs=ssl.CERT_REQUIRED,
        cadata=ca_bytes,
    )


def decode_chunked_body(raw_body):
    out = bytearray()
    pos = 0
    total = len(raw_body)
    while pos < total:
        line_end = raw_body.find(b"\r\n", pos)
        if line_end == -1:
            break
        size_token = raw_body[pos:line_end].split(b";", 1)[0].strip()
        chunk_size = int(size_token, 16)
        pos = line_end + 2
        if chunk_size == 0:
            break
        out.extend(raw_body[pos : pos + chunk_size])
        pos += chunk_size + 2
    return bytes(out)


def write_all(sock, data):
    """Write all bytes in data using memoryview slicing to prevent partial writes."""
    mv = memoryview(data)
    total = len(mv)
    sent = 0
    while sent < total:
        written = sock.write(mv[sent:])
        if written is None or written <= 0:
            raise OSError("Socket write failed or closed mid-transfer")
        sent += written


def post_bins(url_parts, ca_bytes, device_token, payload_bytes):
    """Send HTTP(S) POST with strict TLS verification and return (status_code, body_bytes)."""
    scheme, host, port, path = url_parts
    addr = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0][-1]
    raw_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    raw_sock.settimeout(HTTP_TIMEOUT_S)
    sock = raw_sock
    try:
        raw_sock.connect(addr)
        if scheme == "https":
            if not ca_bytes:
                raise ValueError("CA bundle is required for HTTPS")
            sock = wrap_tls_strict(raw_sock, host, ca_bytes)

        host_header = host if (scheme == "https" and port == 443) or (scheme == "http" and port == 80) else "%s:%d" % (host, port)
        req_lines = [
            "POST %s HTTP/1.1" % path,
            "Host: %s" % host_header,
            "User-Agent: %s" % USER_AGENT,
            "Authorization: Bearer %s" % device_token,
            "Content-Type: application/json",
            "Content-Length: %d" % len(payload_bytes),
            "Connection: close",
            "",
            "",
        ]
        write_all(sock, "\r\n".join(req_lines).encode("utf-8"))
        write_all(sock, payload_bytes)

        chunks = []
        total_read = 0
        while total_read < MAX_HTTP_RESP_BYTES:
            to_read = min(512, MAX_HTTP_RESP_BYTES - total_read)
            data = sock.read(to_read)
            if not data:
                break
            chunks.append(data)
            total_read += len(data)
        raw_resp = b"".join(chunks)
    finally:
        try:
            sock.close()
        except Exception:
            pass

    sep = raw_resp.find(b"\r\n\r\n")
    if sep == -1:
        return -1, b""
    header_bytes = raw_resp[:sep]
    body_bytes = raw_resp[sep + 4 :]

    header_lines = header_bytes.decode("latin-1").split("\r\n")
    status_parts = header_lines[0].split(" ")
    if len(status_parts) < 2:
        return -1, b""
    status_code = int(status_parts[1])

    is_chunked = False
    for line in header_lines[1:]:
        if line.lower().startswith("transfer-encoding:") and "chunked" in line.lower():
            is_chunked = True
            break
    if is_chunked:
        body_bytes = decode_chunked_body(body_bytes)
    return status_code, body_bytes


def connect_wifi(wlan, ssid, password):
    wlan.active(True)
    if not wlan.isconnected():
        wlan.connect(ssid, password)


def sync_ntp():
    try:
        ntptime.settime()
        return True
    except Exception as exc:
        print("[ntp] sync failed:", exc)
        return False


def main():
    print("=== hamwheel pico-w v" + FW_VERSION + " ===")
    cfg = load_config("config.json")
    url_parts = parse_url(cfg["endpoint_url"])
    is_https = url_parts[0] == "https"

    ca_bytes = None
    if is_https:
        ca_path = cfg.get("ca_path", "certs/ca.der")
        ca_bytes = load_ca_bytes(ca_path)
        print("[tls] Loaded CA bundle from", ca_path, "(%d bytes)" % len(ca_bytes))

    clock = MonotonicClock()
    core = BinRingCore()

    sensor_pin = Pin(SENSOR_PIN_NUM, Pin.IN, Pin.PULL_UP)
    sensor_pin.irq(trigger=Pin.IRQ_FALLING, handler=_sensor_irq)

    led = Pin("LED", Pin.OUT)
    led.off()

    wlan = network.WLAN(network.STA_IF)
    connect_wifi(wlan, cfg["wifi_ssid"], cfg.get("wifi_pass", ""))
    last_wifi_try_ms = clock.now_ms()
    ntp_synced = not is_https

    while True:
        # 1. Drain ISR pulse timestamps and advance 1-minute windows.
        drained = drain_irq_ticks()
        for i in range(drained):
            core.on_pulse(clock.resolve_tick_ms(_irq_drain_buf[i]))
        now_ms = clock.now_ms()
        core.tick(now_ms)

        # 2. Maintain Wi-Fi & NTP (for TLS certificate expiration checks).
        if not wlan.isconnected():
            if now_ms - last_wifi_try_ms >= 15000:
                print("[wifi] Reconnecting...")
                connect_wifi(wlan, cfg["wifi_ssid"], cfg.get("wifi_pass", ""))
                last_wifi_try_ms = now_ms
            time.sleep_ms(100)
            continue

        if not ntp_synced:
            ntp_synced = sync_ntp()
            if not ntp_synced:
                time.sleep_ms(1000)
                continue
            print("[ntp] Clock synced for TLS verification.")

        # 3. Upload buffered bins when backoff allows.
        if core.buffered_count() > 0 and core.can_retry(now_ms):
            batch = core.peek_batch(MAX_BATCH_BINS)
            if batch:
                batch_len = len(batch)
                send_now_ms = clock.now_ms()
                payload_obj = {
                    "v": 1,
                    "device_id": cfg["device_id"],
                    "fw": FW_VERSION,
                    "seq": batch[-1][1],
                    "now_ms": send_now_ms,
                    "bins": [
                        {
                            "end_ms": b[0],
                            "rev": b[2],
                            "min_dt_ms": None if b[3] == 0 else b[3],
                        }
                        for b in batch
                    ],
                }
                payload_bytes = json.dumps(payload_obj).encode("utf-8")
                # Free intermediate Python objects before TLS handshake to keep heap headroom.
                batch = None
                payload_obj = None
                gc.collect()
                try:
                    status, body = post_bins(url_parts, ca_bytes, cfg["device_token"], payload_bytes)
                    if status == 200:
                        parsed = json.loads(body.decode("utf-8"))
                        ack_seq = int(parsed.get("ack_seq", 0))
                        popped = core.ack(ack_seq)
                        if popped > 0:
                            core.on_upload_success()
                            print(
                                "[net] POST ok (bins=%d ack_seq=%d popped=%d rem=%d)"
                                % (batch_len, ack_seq, popped, core.buffered_count())
                            )
                        else:
                            delay = core.on_upload_failure(clock.now_ms())
                            print(
                                "[net] POST ack rejected (ack_seq=%d popped=0); backing off %d ms"
                                % (ack_seq, delay)
                            )
                    else:
                        delay = core.on_upload_failure(clock.now_ms())
                        print("[net] POST HTTP %d; backing off %d ms" % (status, delay))
                except Exception as exc:
                    delay = core.on_upload_failure(clock.now_ms())
                    print("[net] POST error (%s); backing off %d ms" % (exc, delay))
                finally:
                    payload_bytes = None
                    gc.collect()

        time.sleep_ms(50)


if __name__ == "__main__":
    main()
