#include "pulsecore.hpp"

#include <limits>

namespace hamwheel {

namespace {

/// Minimal zero-allocation JSON writer with strict bounds checking.
class JsonBuf {
 public:
  JsonBuf(char* buf, size_t cap) : buf_(buf), cap_(cap), pos_(0), ok_(buf != nullptr && cap > 0) {}

  bool ok() const { return ok_; }
  size_t size() const { return ok_ ? pos_ : 0; }

  void put_char(char c) {
    if (!ok_) {
      return;
    }
    if (pos_ + 1 >= cap_) {  // Reserve 1 byte for null terminator.
      ok_ = false;
      return;
    }
    buf_[pos_++] = c;
  }

  void put_literal(const char* s) {
    if (!ok_ || s == nullptr) {
      ok_ = false;
      return;
    }
    while (*s != '\0') {
      put_char(*s++);
    }
  }

  void put_u64(uint64_t val) {
    if (!ok_) {
      return;
    }
    char tmp[24];
    size_t len = 0;
    if (val == 0) {
      tmp[len++] = '0';
    } else {
      while (val > 0) {
        tmp[len++] = static_cast<char>('0' + (val % 10ULL));
        val /= 10ULL;
      }
    }
    while (len > 0) {
      put_char(tmp[--len]);
    }
  }

  void put_escaped_string(const char* s) {
    if (!ok_ || s == nullptr) {
      ok_ = false;
      return;
    }
    put_char('"');
    static constexpr char kHex[] = "0123456789abcdef";
    while (*s != '\0') {
      const unsigned char ch = static_cast<unsigned char>(*s++);
      switch (ch) {
        case '"':
          put_literal("\\\"");
          break;
        case '\\':
          put_literal("\\\\");
          break;
        case '\b':
          put_literal("\\b");
          break;
        case '\f':
          put_literal("\\f");
          break;
        case '\n':
          put_literal("\\n");
          break;
        case '\r':
          put_literal("\\r");
          break;
        case '\t':
          put_literal("\\t");
          break;
        default:
          if (ch < 0x20U) {
            put_literal("\\u00");
            put_char(kHex[(ch >> 4) & 0x0FU]);
            put_char(kHex[ch & 0x0FU]);
          } else {
            put_char(static_cast<char>(ch));
          }
          break;
      }
    }
    put_char('"');
  }

  size_t finish() {
    if (buf_ == nullptr || cap_ == 0) {
      return 0;
    }
    if (!ok_) {
      buf_[0] = '\0';
      return 0;
    }
    buf_[pos_] = '\0';
    return pos_;
  }

 private:
  char* buf_;
  size_t cap_;
  size_t pos_;
  bool ok_;
};

}  // namespace

PulseCore::PulseCore(uint32_t debounce_ms, uint64_t window_ms)
    : debounce_ms_(debounce_ms),
      window_ms_(window_ms == 0 ? kDefaultWindowMs : window_ms),
      current_bin_start_ms_(0),
      current_bin_end_ms_(window_ms_),
      current_rev_(0),
      current_min_dt_ms_(0),
      has_last_pulse_(false),
      last_pulse_ms_(0),
      next_seq_(1),
      last_seq_(0),
      in_flight_end_seq_(0),
      dropped_bins_(0),
      consecutive_failures_(0),
      next_retry_ms_(0),
      ring_{},
      head_(0),
      count_(0) {}

void PulseCore::reset() {
  current_bin_start_ms_ = 0;
  current_bin_end_ms_ = window_ms_;
  current_rev_ = 0;
  current_min_dt_ms_ = 0;
  has_last_pulse_ = false;
  last_pulse_ms_ = 0;
  next_seq_ = 1;
  last_seq_ = 0;
  in_flight_end_seq_ = 0;
  dropped_bins_ = 0;
  consecutive_failures_ = 0;
  next_retry_ms_ = 0;
  head_ = 0;
  count_ = 0;
}

uint32_t PulseCore::alloc_seq() {
  const uint32_t seq = next_seq_;
  ++next_seq_;
  if (next_seq_ == 0) {
    next_seq_ = 1;  // Reserve 0 as "no sequence".
  }
  last_seq_ = seq;
  return seq;
}

void PulseCore::push_bin(const BinRecord& record) {
  if (count_ == kRingCapacity) {
    ring_[head_] = record;
    head_ = (head_ + 1U) % kRingCapacity;
    if (dropped_bins_ < std::numeric_limits<uint32_t>::max()) {
      ++dropped_bins_;
    }
  } else {
    const size_t tail = (head_ + count_) % kRingCapacity;
    ring_[tail] = record;
    ++count_;
  }
}

uint32_t PulseCore::tick(uint64_t now_ms) {
  const uint64_t kMaxU64 = std::numeric_limits<uint64_t>::max();
  const uint64_t kMaxU32 = static_cast<uint64_t>(std::numeric_limits<uint32_t>::max());

  if (now_ms < current_bin_end_ms_ || current_bin_start_ms_ > kMaxU64 - window_ms_) {
    return 0;
  }

  uint32_t finalized = 0;

  // 1. Finalize the active window that may hold accumulated revolutions.
  BinRecord active{};
  active.end_ms = current_bin_end_ms_;
  active.seq = alloc_seq();
  active.rev = current_rev_;
  active.min_dt_ms = current_min_dt_ms_;
  push_bin(active);
  ++finalized;

  current_bin_start_ms_ = current_bin_end_ms_;
  current_rev_ = 0;
  current_min_dt_ms_ = 0;
  if (current_bin_end_ms_ <= kMaxU64 - window_ms_) {
    current_bin_end_ms_ += window_ms_;
  } else {
    current_bin_end_ms_ = kMaxU64;
    return finalized;
  }

  // 2. Finalize any additional fully elapsed idle windows before now_ms.
  if (now_ms >= current_bin_end_ms_) {
    const uint64_t remaining_empty = (now_ms - current_bin_start_ms_) / window_ms_;

    // Fast-forward if an extreme time jump exceeds ring capacity so tick() stays O(kRingCapacity).
    if (remaining_empty > kRingCapacity) {
      const uint64_t skip = remaining_empty - kRingCapacity;
      // All existing buffered bins plus the skipped empty ones are evicted.
      const uint64_t evicted = static_cast<uint64_t>(count_) + skip;
      if (evicted > kMaxU32 || static_cast<uint64_t>(dropped_bins_) > kMaxU32 - evicted) {
        dropped_bins_ = std::numeric_limits<uint32_t>::max();
      } else {
        dropped_bins_ += static_cast<uint32_t>(evicted);
      }

      // Advance sequence counter across skipped bins (preserving reserved 0).
      const uint64_t offset =
          (static_cast<uint64_t>(next_seq_ - 1U) + (skip % kMaxU32)) % kMaxU32;
      next_seq_ = static_cast<uint32_t>(offset + 1U);
      last_seq_ = (next_seq_ > 1U) ? (next_seq_ - 1U) : std::numeric_limits<uint32_t>::max();

      current_bin_start_ms_ += skip * window_ms_;
      current_bin_end_ms_ = current_bin_start_ms_ + window_ms_;
      head_ = 0;
      count_ = 0;
      in_flight_end_seq_ = 0;
      if (skip > kMaxU32 || static_cast<uint64_t>(finalized) > kMaxU32 - skip) {
        finalized = std::numeric_limits<uint32_t>::max();
      } else {
        finalized += static_cast<uint32_t>(skip);
      }
    }

    while (now_ms >= current_bin_end_ms_) {
      BinRecord empty_bin{};
      empty_bin.end_ms = current_bin_end_ms_;
      empty_bin.seq = alloc_seq();
      empty_bin.rev = 0;
      empty_bin.min_dt_ms = 0;
      push_bin(empty_bin);
      if (finalized < std::numeric_limits<uint32_t>::max()) {
        ++finalized;
      }

      current_bin_start_ms_ = current_bin_end_ms_;
      if (current_bin_end_ms_ <= kMaxU64 - window_ms_) {
        current_bin_end_ms_ += window_ms_;
      } else {
        current_bin_end_ms_ = kMaxU64;
        break;
      }
    }
  }

  return finalized;
}

bool PulseCore::on_pulse(uint64_t pulse_ms) {
  // Reject non-monotonic or already-finalized timestamps.
  if (pulse_ms < current_bin_start_ms_) {
    return false;
  }
  if (has_last_pulse_) {
    if (pulse_ms < last_pulse_ms_) {
      return false;
    }
    const uint64_t dt = pulse_ms - last_pulse_ms_;
    if (dt < static_cast<uint64_t>(debounce_ms_)) {
      return false;
    }
  }

  // Advance any completed 60-second windows before recording this pulse.
  tick(pulse_ms);

  // Compute inter-pulse interval against the previous accepted pulse (may cross bin boundary).
  if (has_last_pulse_) {
    const uint64_t dt = pulse_ms - last_pulse_ms_;
    const uint64_t min_dt = debounce_ms_ > 0 ? static_cast<uint64_t>(debounce_ms_) : 1ULL;
    if (dt >= min_dt && dt <= static_cast<uint64_t>(kMaxValidDtMs)) {
      const uint16_t dt16 = static_cast<uint16_t>(dt);
      if (current_min_dt_ms_ == 0 || dt16 < current_min_dt_ms_) {
        current_min_dt_ms_ = dt16;
      }
    }
  }

  if (current_rev_ < std::numeric_limits<uint16_t>::max()) {
    ++current_rev_;
  }
  last_pulse_ms_ = pulse_ms;
  has_last_pulse_ = true;
  return true;
}

BatchMeta PulseCore::peek_batch(BinRecord* out_bins, size_t max_bins) {
  BatchMeta meta{0, 0, 0};
  if (count_ == 0 || max_bins == 0) {
    in_flight_end_seq_ = 0;
    return meta;
  }

  size_t limit = max_bins;
  if (limit > kMaxBatchBins) {
    limit = kMaxBatchBins;
  }
  if (limit > count_) {
    limit = count_;
  }

  for (size_t i = 0; i < limit; ++i) {
    const size_t idx = (head_ + i) % kRingCapacity;
    if (out_bins != nullptr) {
      out_bins[i] = ring_[idx];
    }
  }

  meta.count = limit;
  meta.start_seq = ring_[head_].seq;
  meta.end_seq = ring_[(head_ + limit - 1U) % kRingCapacity].seq;
  in_flight_end_seq_ = meta.end_seq;
  return meta;
}

size_t PulseCore::ack(uint32_t ack_seq) {
  // Reject uninitialized ACK or future sequence numbers beyond the last in-flight batch.
  if (ack_seq == 0 || in_flight_end_seq_ == 0 || ack_seq > in_flight_end_seq_) {
    return 0;
  }

  size_t popped = 0;
  while (count_ > 0 && ring_[head_].seq <= ack_seq) {
    head_ = (head_ + 1U) % kRingCapacity;
    --count_;
    ++popped;
  }

  if (ack_seq == in_flight_end_seq_ || count_ == 0 || ring_[head_].seq > in_flight_end_seq_) {
    in_flight_end_seq_ = 0;
  }
  return popped;
}

uint32_t PulseCore::compute_backoff_ms(uint32_t consecutive_failures, int32_t jitter_permille) {
  if (consecutive_failures == 0) {
    return 0;
  }

  // Clamp shift exponent so bit shifts never overflow: 5000 * 2^6 = 320000 > 300000 cap.
  const uint32_t shift = (consecutive_failures - 1U) < 6U ? (consecutive_failures - 1U) : 6U;
  uint32_t base = kBackoffBaseMs << shift;
  if (base > kBackoffMaxMs) {
    base = kBackoffMaxMs;
  }

  // Clamp deterministic jitter input to [-1000, 1000] (representing -10%..+10%).
  int32_t clamped_jitter = jitter_permille;
  if (clamped_jitter < -1000) {
    clamped_jitter = -1000;
  } else if (clamped_jitter > 1000) {
    clamped_jitter = 1000;
  }

  const int64_t max_delta = static_cast<int64_t>(base / 10U);
  const int64_t delta = (max_delta * static_cast<int64_t>(clamped_jitter)) / 1000LL;
  int64_t result = static_cast<int64_t>(base) + delta;

  if (result < 1000LL) {
    result = 1000LL;
  } else if (result > static_cast<int64_t>(kBackoffMaxMs)) {
    result = static_cast<int64_t>(kBackoffMaxMs);
  }
  return static_cast<uint32_t>(result);
}

void PulseCore::on_upload_success() {
  consecutive_failures_ = 0;
  next_retry_ms_ = 0;
}

uint32_t PulseCore::on_upload_failure(uint64_t now_ms, int32_t jitter_permille) {
  if (consecutive_failures_ < std::numeric_limits<uint32_t>::max()) {
    ++consecutive_failures_;
  }
  const uint32_t delay_ms = compute_backoff_ms(consecutive_failures_, jitter_permille);
  const uint64_t kMaxU64 = std::numeric_limits<uint64_t>::max();
  next_retry_ms_ = (now_ms <= kMaxU64 - static_cast<uint64_t>(delay_ms))
                       ? (now_ms + static_cast<uint64_t>(delay_ms))
                       : kMaxU64;
  return delay_ms;
}

bool PulseCore::can_retry(uint64_t now_ms) const {
  if (consecutive_failures_ == 0) {
    return true;
  }
  return now_ms >= next_retry_ms_;
}

size_t format_batch_json(char* out_buf,
                         size_t out_cap,
                         const char* device_id,
                         const char* fw_version,
                         uint64_t now_ms,
                         const BinRecord* bins,
                         size_t bins_count) {
  if (out_buf == nullptr || out_cap == 0) {
    return 0;
  }
  if (device_id == nullptr || fw_version == nullptr || bins == nullptr || bins_count == 0 ||
      bins_count > kMaxBatchBins) {
    out_buf[0] = '\0';
    return 0;
  }

  const uint32_t top_seq = bins[bins_count - 1U].seq;

  JsonBuf w(out_buf, out_cap);
  w.put_literal("{\"v\":1,\"device_id\":");
  w.put_escaped_string(device_id);
  w.put_literal(",\"fw\":");
  w.put_escaped_string(fw_version);
  w.put_literal(",\"seq\":");
  w.put_u64(static_cast<uint64_t>(top_seq));
  w.put_literal(",\"now_ms\":");
  w.put_u64(now_ms);
  w.put_literal(",\"bins\":[");

  for (size_t i = 0; i < bins_count; ++i) {
    if (i > 0) {
      w.put_char(',');
    }
    w.put_literal("{\"end_ms\":");
    w.put_u64(bins[i].end_ms);
    w.put_literal(",\"rev\":");
    w.put_u64(static_cast<uint64_t>(bins[i].rev));
    w.put_literal(",\"min_dt_ms\":");
    if (bins[i].min_dt_ms == 0) {
      w.put_literal("null");
    } else {
      w.put_u64(static_cast<uint64_t>(bins[i].min_dt_ms));
    }
    w.put_char('}');
  }

  w.put_literal("]}");
  return w.finish();
}

}  // namespace hamwheel
