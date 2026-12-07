"""Hamwheel USB bench-test firmware for BBC micro:bit V2 (MicroPython).

Supports two sensor modes:
  - "compass": Built-in LSM303AGR magnetometer with startup baseline calibration
               and hysteresis in nanotesla (nT). Note: 100 Hz max ODR limits
               very fast spins (> ~3-4 rev/s depending on magnet width).
  - "reed":    External reed switch or 3.3V Hall sensor on P0/GND with fast
               1-2 ms polling (no 100 Hz magnetometer ceiling).

Serial protocol (115200 8N1, forwarded by tools/serial_bridge.py):
  Device -> Bridge: H,<now_ms>,<fw>*XX
  Device -> Bridge: B,<seq>,<end_ms>,<rev>,<min_dt_ms>*XX   ("-" means null)
  Bridge -> Device: ACK,<seq>
"""

from microbit import compass, display, pin0, running_time, sleep, uart

FW_VERSION = "0.1.0"

# Select "compass" (built-in magnetometer) or "reed" (switch on P0 and GND).
SENSOR_MODE = "compass"

DEBOUNCE_MS = 15
WINDOW_MS = 60000
MAX_VALID_DT_MS = 60000
RING_CAPACITY = 120  # 2 hours of 1-minute bins (drop-oldest on overflow)
RETRANSMIT_INTERVAL_MS = 15000
RETRANSMIT_CHUNK_SIZE = 10

# Magnetometer hysteresis thresholds in microtesla (uT) so squared-distance math
# stays within zero-allocation 31-bit MicroPython small ints.
# 80 uT to trigger (80^2 = 6400); 40 uT to re-arm (40^2 = 1600).
HIGH_THRESHOLD_UT = 80
LOW_THRESHOLD_UT = 40
HIGH_THRESH_SQ_UT = HIGH_THRESHOLD_UT * HIGH_THRESHOLD_UT
LOW_THRESH_SQ_UT = LOW_THRESHOLD_UT * LOW_THRESHOLD_UT
CALIBRATION_SAMPLES = 50


class BinBuffer:
    """15 ms debounce, 60s window binning, drop-oldest ring buffer, and safe ACK."""

    def __init__(self):
        self._bins = []  # List of (end_ms, seq, rev, min_dt_ms)
        self._bin_start_ms = 0
        self._bin_end_ms = WINDOW_MS
        self._rev = 0
        self._min_dt_ms = 0

        self._has_last_pulse = False
        self._last_pulse_ms = 0

        self._next_seq = 1
        self._in_flight_end_seq = 0

    def _push_bin(self, end_ms, rev, min_dt_ms):
        seq = self._next_seq
        self._next_seq += 1
        if len(self._bins) >= RING_CAPACITY:
            self._bins.pop(0)
        rec = (end_ms, seq, rev, min_dt_ms)
        self._bins.append(rec)
        return rec

    def tick(self, now_ms):
        newly_finalized = []
        while now_ms >= self._bin_end_ms:
            rec = self._push_bin(self._bin_end_ms, self._rev, self._min_dt_ms)
            newly_finalized.append(rec)
            self._bin_start_ms = self._bin_end_ms
            self._bin_end_ms += WINDOW_MS
            self._rev = 0
            self._min_dt_ms = 0
        return newly_finalized

    def on_pulse(self, pulse_ms):
        if pulse_ms < self._bin_start_ms:
            return []
        if self._has_last_pulse:
            if pulse_ms < self._last_pulse_ms:
                return []
            if (pulse_ms - self._last_pulse_ms) < DEBOUNCE_MS:
                return []

        finalized = self.tick(pulse_ms)

        if self._has_last_pulse:
            dt = pulse_ms - self._last_pulse_ms
            if DEBOUNCE_MS <= dt <= MAX_VALID_DT_MS:
                if self._min_dt_ms == 0 or dt < self._min_dt_ms:
                    self._min_dt_ms = dt

        self._rev += 1
        self._last_pulse_ms = pulse_ms
        self._has_last_pulse = True
        return finalized

    def mark_sent(self, seq):
        if seq > self._in_flight_end_seq:
            self._in_flight_end_seq = seq

    def pending_bins(self):
        return self._bins

    def ack(self, ack_seq):
        if ack_seq <= 0 or self._in_flight_end_seq == 0 or ack_seq > self._in_flight_end_seq:
            return 0
        popped = 0
        while self._bins and self._bins[0][1] <= ack_seq:
            self._bins.pop(0)
            popped += 1
        if ack_seq == self._in_flight_end_seq or not self._bins:
            self._in_flight_end_seq = 0
        return popped


def xor_checksum(body):
    """Compute two-character uppercase hex XOR checksum over ASCII payload."""
    xor = 0
    for ch in body:
        xor ^= ord(ch)
    return "%02X" % xor


def emit_line(body):
    uart.write("%s*%s\n" % (body, xor_checksum(body)))


def emit_hello(now_ms):
    emit_line("H,%d,%s" % (now_ms, FW_VERSION))


def emit_bin(rec):
    end_ms, seq, rev, min_dt_ms = rec
    dt_field = "-" if min_dt_ms == 0 else str(min_dt_ms)
    emit_line("B,%d,%d,%d,%s" % (seq, end_ms, rev, dt_field))


def calibrate_compass_baseline():
    """Average ambient magnetic field vector (nT) at startup without tilt calibration."""
    display.set_pixel(2, 2, 2)  # Dim center pixel during calibration
    sx = 0
    sy = 0
    sz = 0
    for _ in range(CALIBRATION_SAMPLES):
        sx += compass.get_x()
        sy += compass.get_y()
        sz += compass.get_z()
        sleep(10)
    display.clear()  # Keep LEDs off during operation (nocturnal-friendly)
    return (
        sx // CALIBRATION_SAMPLES,
        sy // CALIBRATION_SAMPLES,
        sz // CALIBRATION_SAMPLES,
    )


def poll_uart_acks(buf, rx_accum):
    """Non-blocking read of incoming ACK,<seq> lines from tools/serial_bridge.py."""
    popped_total = 0
    if uart.any():
        chunk = uart.read()
        if chunk:
            try:
                rx_accum += chunk.decode("ascii")
            except Exception:
                rx_accum = ""
            # Guard against unbounded line buffer on noisy serial lines.
            if len(rx_accum) > 256:
                rx_accum = rx_accum[-128:]
            while "\n" in rx_accum:
                line, rx_accum = rx_accum.split("\n", 1)
                line = line.strip()
                if line.startswith("ACK,"):
                    try:
                        ack_seq = int(line[4:])
                        popped_total += buf.ack(ack_seq)
                    except ValueError:
                        pass
    return rx_accum, popped_total


def main():
    uart.init(baudrate=115200)
    display.clear()

    buf = BinBuffer()
    rx_accum = ""

    if SENSOR_MODE == "compass":
        bx, by, bz = calibrate_compass_baseline()
        magnet_active = False
        poll_sleep_ms = 5  # ~100 Hz magnetometer ceiling
    elif SENSOR_MODE == "reed":
        pin0.set_pull(pin0.PULL_UP)
        prev_level = pin0.read_digital()
        poll_sleep_ms = 1  # Fast 1-2 ms polling for reed switch
    else:
        raise ValueError("Unsupported SENSOR_MODE: " + str(SENSOR_MODE))

    emit_hello(running_time())
    last_tx_ms = running_time()
    retransmit_continue = False

    while True:
        now_ms = running_time()
        triggered = False

        if SENSOR_MODE == "compass":
            # Scale deltas from nT to uT so squared-distance stays in small ints.
            dx = (compass.get_x() - bx) // 1000
            dy = (compass.get_y() - by) // 1000
            dz = (compass.get_z() - bz) // 1000
            dist_sq = dx * dx + dy * dy + dz * dz
            if not magnet_active and dist_sq >= HIGH_THRESH_SQ_UT:
                magnet_active = True
                triggered = True
            elif magnet_active and dist_sq <= LOW_THRESH_SQ_UT:
                magnet_active = False
        else:
            level = pin0.read_digital()
            if prev_level == 1 and level == 0:
                triggered = True
            prev_level = level

        if triggered:
            finalized = buf.on_pulse(now_ms)
        else:
            finalized = buf.tick(now_ms)

        if finalized:
            # Always emit a fresh H,<now_ms>,<fw> anchor before newly finalized bins.
            emit_hello(now_ms)
            for rec in finalized:
                emit_bin(rec)
                buf.mark_sent(rec[1])
            last_tx_ms = now_ms

        rx_accum, popped = poll_uart_acks(buf, rx_accum)
        if popped > 0:
            retransmit_continue = True

        # Periodically retransmit unacknowledged bins in bounded chunks so sensor
        # polling isn't blacked out and retransmit storms do not occur.
        pending = buf.pending_bins()
        if not pending:
            retransmit_continue = False
        elif retransmit_continue or (now_ms - last_tx_ms) >= RETRANSMIT_INTERVAL_MS:
            retransmit_continue = False
            emit_hello(running_time())
            chunk_count = 0
            for rec in pending:
                if chunk_count >= RETRANSMIT_CHUNK_SIZE:
                    break
                emit_bin(rec)
                buf.mark_sent(rec[1])
                chunk_count += 1
            last_tx_ms = running_time()
            rx_accum, chunk_popped = poll_uart_acks(buf, rx_accum)
            if chunk_popped > 0 and buf.pending_bins():
                retransmit_continue = True

        sleep(poll_sleep_ms)


if __name__ == "__main__":
    main()
