#pragma once

#include <cstddef>
#include <cstdint>

namespace hamwheel {

/// Fixed-size 16-byte telemetry bin record for 24-hour RAM ring storage.
struct BinRecord {
  uint64_t end_ms;     ///< Monotonic uptime (ms) at the end of this 60s window.
  uint32_t seq;        ///< Monotonically increasing bin sequence number (>= 1).
  uint16_t rev;        ///< Wheel revolution count in this window.
  uint16_t min_dt_ms;  ///< Shortest valid inter-pulse interval (ms), or 0 (JSON null).
};

static_assert(sizeof(BinRecord) == 16, "BinRecord must be exactly 16 bytes");

/// Metadata returned when peeking a batch of buffered bins for upload.
struct BatchMeta {
  size_t count;        ///< Number of bins copied into the caller's buffer.
  uint32_t start_seq;  ///< Sequence number of the first bin in the batch (0 if empty).
  uint32_t end_seq;    ///< Sequence number of the last bin in the batch (0 if empty).
};

/// Default configuration constants.
constexpr uint64_t kDefaultWindowMs = 60000ULL;
constexpr uint32_t kDefaultDebounceMs = 15U;
constexpr uint32_t kMaxValidDtMs = 60000U;
constexpr size_t kRingCapacity = 1440U;    ///< 24 hours of 1-minute bins (22.5 KiB).
constexpr size_t kMaxBatchBins = 120U;     ///< Protocol max bins per POST request.
constexpr uint32_t kBackoffBaseMs = 5000U;
constexpr uint32_t kBackoffMaxMs = 300000U;

/// Portable, zero-allocation telemetry core for wheel pulse debouncing,
/// 60-second window binning, 24-hour ring buffering, ACK handling, and backoff.
class PulseCore {
 public:
  explicit PulseCore(uint32_t debounce_ms = kDefaultDebounceMs,
                     uint64_t window_ms = kDefaultWindowMs);

  /// Reset all runtime state (keeps configured debounce_ms and window_ms).
  void reset();

  /// Process an active-low pulse timestamp (64-bit monotonic ms).
  /// Returns true if the pulse was accepted, false if rejected (debounced or out-of-order).
  bool on_pulse(uint64_t pulse_ms);

  /// Advance binning clock to now_ms, finalizing any completed 60-second windows.
  /// Returns the number of newly finalized bins pushed into the ring buffer.
  uint32_t tick(uint64_t now_ms);

  /// Copy up to min(max_bins, kMaxBatchBins) oldest buffered bins into out_bins
  /// and mark them as in-flight for safe ACK validation.
  BatchMeta peek_batch(BinRecord* out_bins, size_t max_bins = kMaxBatchBins);

  /// Acknowledge server receipt up to ack_seq.
  /// Pops buffered bins with seq <= ack_seq ONLY when 0 < ack_seq <= in_flight_end_seq_.
  /// Returns the number of bins popped from the ring buffer.
  size_t ack(uint32_t ack_seq);

  /// Record a successful upload (resets retry backoff state).
  void on_upload_success();

  /// Record a failed upload and schedule the next retry timestamp.
  /// jitter_permille is a deterministic value in [-1000, 1000] applying up to +/-10% jitter.
  /// Returns the computed backoff delay in ms.
  uint32_t on_upload_failure(uint64_t now_ms, int32_t jitter_permille = 0);

  /// Returns true if no retry backoff is active or now_ms has reached next_retry_ms_.
  bool can_retry(uint64_t now_ms) const;

  /// Pure helper computing exponential backoff (5s -> 10s -> ... -> 300s cap)
  /// with optional deterministic +/-10% jitter (jitter_permille in [-1000, 1000]).
  static uint32_t compute_backoff_ms(uint32_t consecutive_failures,
                                     int32_t jitter_permille = 0);

  size_t buffered_count() const { return count_; }
  size_t capacity() const { return kRingCapacity; }
  bool empty() const { return count_ == 0; }
  uint32_t dropped_bins() const { return dropped_bins_; }
  uint32_t last_seq() const { return last_seq_; }
  uint32_t in_flight_end_seq() const { return in_flight_end_seq_; }
  uint32_t consecutive_failures() const { return consecutive_failures_; }
  uint64_t next_retry_ms() const { return next_retry_ms_; }
  uint32_t debounce_ms() const { return debounce_ms_; }
  uint64_t window_ms() const { return window_ms_; }

 private:
  void push_bin(const BinRecord& record);
  uint32_t alloc_seq();

  uint32_t debounce_ms_;
  uint64_t window_ms_;

  // Active window state: [current_bin_start_ms_, current_bin_end_ms_)
  uint64_t current_bin_start_ms_;
  uint64_t current_bin_end_ms_;
  uint16_t current_rev_;
  uint16_t current_min_dt_ms_;

  // Pulse debounce & inter-pulse timing state
  bool has_last_pulse_;
  uint64_t last_pulse_ms_;

  // Sequence & in-flight ACK tracking
  uint32_t next_seq_;
  uint32_t last_seq_;
  uint32_t in_flight_end_seq_;
  uint32_t dropped_bins_;

  // Upload retry backoff state
  uint32_t consecutive_failures_;
  uint64_t next_retry_ms_;

  // Static FIFO ring buffer (drop-oldest on overflow)
  BinRecord ring_[kRingCapacity];
  size_t head_;
  size_t count_;
};

/// Serialize a batch of BinRecords into a valid /api/v1/bins JSON payload
/// without heap allocation. Writes a null-terminated string to out_buf.
/// Returns bytes written (excluding null terminator), or 0 on error/overflow.
size_t format_batch_json(char* out_buf,
                         size_t out_cap,
                         const char* device_id,
                         const char* fw_version,
                         uint64_t now_ms,
                         const BinRecord* bins,
                         size_t bins_count);

}  // namespace hamwheel
