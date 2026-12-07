#include "pulsecore.hpp"

#include <cstdio>
#include <cstring>
#include <limits>

namespace {

int g_failures = 0;
int g_tests_run = 0;

#define CHECK(cond)                                                              \
  do {                                                                           \
    if (!(cond)) {                                                               \
      std::fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, #cond);     \
      ++g_failures;                                                              \
      return;                                                                    \
    }                                                                            \
  } while (0)

#define CHECK_EQ(actual, expected)                                               \
  do {                                                                           \
    const auto _a = (actual);                                                    \
    const auto _e = (expected);                                                  \
    if (!(_a == _e)) {                                                           \
      std::fprintf(stderr, "FAIL [%s:%d]: %s != %s\n", __FILE__, __LINE__,       \
                   #actual, #expected);                                          \
      ++g_failures;                                                              \
      return;                                                                    \
    }                                                                            \
  } while (0)

#define RUN_TEST(fn)                                                             \
  do {                                                                           \
    const int before = g_failures;                                               \
    ++g_tests_run;                                                               \
    fn();                                                                        \
    if (g_failures == before) {                                                  \
      std::printf("PASS: %s\n", #fn);                                            \
    }                                                                            \
  } while (0)

void test_bin_record_size() {
  static_assert(sizeof(hamwheel::BinRecord) == 16, "BinRecord must be 16 bytes");
  CHECK_EQ(sizeof(hamwheel::BinRecord), static_cast<size_t>(16));
  CHECK_EQ(hamwheel::kRingCapacity * sizeof(hamwheel::BinRecord), static_cast<size_t>(23040));
}

void test_debounce_boundary() {
  hamwheel::PulseCore core(15, 60000);

  // First pulse at t=0 is always accepted.
  CHECK(core.on_pulse(0));
  // 14 ms later: rejected (< 15 ms).
  CHECK(!core.on_pulse(14));
  // 15 ms later: accepted (== 15 ms).
  CHECK(core.on_pulse(15));
  // 29 ms (14 ms after t=15): rejected.
  CHECK(!core.on_pulse(29));
  // 30 ms (15 ms after t=15): accepted.
  CHECK(core.on_pulse(30));
  // Non-monotonic timestamp: rejected.
  CHECK(!core.on_pulse(25));

  CHECK_EQ(core.tick(60000), 1U);

  hamwheel::BinRecord out[4];
  const auto meta = core.peek_batch(out, 4);
  CHECK_EQ(meta.count, static_cast<size_t>(1));
  CHECK_EQ(out[0].end_ms, 60000ULL);
  CHECK_EQ(out[0].seq, 1U);
  CHECK_EQ(out[0].rev, static_cast<uint16_t>(3));
  CHECK_EQ(out[0].min_dt_ms, static_cast<uint16_t>(15));
}

void test_window_boundary_half_open() {
  hamwheel::PulseCore core;

  // Pulse at 59999 ms belongs to [0, 60000).
  CHECK(core.on_pulse(59999));
  CHECK_EQ(core.tick(59999), 0U);
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(0));

  // Pulse at 60000 ms finalizes [0, 60000) and belongs to [60000, 120000).
  // Note: 60000 - 59999 = 1 ms < 15 ms debounce, so let's test tick(60000) and pulse at 60000 separately.
  hamwheel::PulseCore core2;
  CHECK(core2.on_pulse(59500));
  CHECK(core2.on_pulse(59999));  // dt = 499 ms, in bin 0
  CHECK_EQ(core2.tick(59999), 0U);
  CHECK_EQ(core2.buffered_count(), static_cast<size_t>(0));

  // Exact boundary tick at 60000 finalizes bin 0.
  CHECK_EQ(core2.tick(60000), 1U);
  CHECK_EQ(core2.buffered_count(), static_cast<size_t>(1));

  // Another core: pulse right at 60000 after pulse at 59000 -> bin 0 has 1 rev, bin 1 has 1 rev.
  hamwheel::PulseCore core3;
  CHECK(core3.on_pulse(59000));
  CHECK(core3.on_pulse(60000));  // dt = 1000 ms, lands in [60000, 120000)
  CHECK_EQ(core3.buffered_count(), static_cast<size_t>(1));
  CHECK_EQ(core3.tick(120000), 1U);
  CHECK_EQ(core3.buffered_count(), static_cast<size_t>(2));

  hamwheel::BinRecord out[4];
  const auto meta = core3.peek_batch(out, 4);
  CHECK_EQ(meta.count, static_cast<size_t>(2));
  CHECK_EQ(out[0].end_ms, 60000ULL);
  CHECK_EQ(out[0].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[0].min_dt_ms, static_cast<uint16_t>(0));  // first pulse after boot
  CHECK_EQ(out[1].end_ms, 120000ULL);
  CHECK_EQ(out[1].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[1].min_dt_ms, static_cast<uint16_t>(1000));  // cross-boundary dt
}

void test_min_dt_rules() {
  hamwheel::PulseCore core;

  // Bin 0 [0, 60000): empty (rev == 0) -> min_dt_ms == 0 (null).
  CHECK_EQ(core.tick(60000), 1U);

  // Bin 1 [60000, 120000): first pulse after boot at 70000 -> rev == 1, min_dt_ms == 0 (null).
  CHECK(core.on_pulse(70000));
  CHECK_EQ(core.tick(120000), 1U);

  // Bin 2 [120000, 180000): isolated pulse after 60001 ms idle (at 130001) -> min_dt_ms == 0.
  CHECK(core.on_pulse(130001));
  CHECK_EQ(core.tick(180000), 1U);

  // Bin 3 [180000, 240000): exact 60000 ms after previous pulse (at 190001) -> valid min_dt_ms == 60000.
  CHECK(core.on_pulse(190001));
  CHECK_EQ(core.tick(240000), 1U);

  // Bin 4 [240000, 300000): multiple pulses, shortest dt wins (350 ms).
  CHECK(core.on_pulse(250000));  // dt = 59999 ms
  CHECK(core.on_pulse(250500));  // dt = 500 ms
  CHECK(core.on_pulse(250850));  // dt = 350 ms
  CHECK(core.on_pulse(299800));  // dt = 48950 ms

  // Bin 5 [300000, 360000): cross-boundary continuous spin at 300120 (dt = 320 ms from 299800).
  CHECK(core.on_pulse(300120));
  CHECK_EQ(core.tick(360000), 1U);

  hamwheel::BinRecord out[8];
  const auto meta = core.peek_batch(out, 8);
  CHECK_EQ(meta.count, static_cast<size_t>(6));

  // Bin 0: rev=0 -> min_dt_ms=0
  CHECK_EQ(out[0].rev, static_cast<uint16_t>(0));
  CHECK_EQ(out[0].min_dt_ms, static_cast<uint16_t>(0));

  // Bin 1: first pulse after boot -> min_dt_ms=0
  CHECK_EQ(out[1].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[1].min_dt_ms, static_cast<uint16_t>(0));

  // Bin 2: isolated after >60s idle (60001 ms) -> min_dt_ms=0
  CHECK_EQ(out[2].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[2].min_dt_ms, static_cast<uint16_t>(0));

  // Bin 3: exact 60000 ms interval -> min_dt_ms=60000
  CHECK_EQ(out[3].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[3].min_dt_ms, static_cast<uint16_t>(60000));

  // Bin 4: shortest dt = 350 ms
  CHECK_EQ(out[4].rev, static_cast<uint16_t>(4));
  CHECK_EQ(out[4].min_dt_ms, static_cast<uint16_t>(350));

  // Bin 5: cross-boundary spin -> rev=1, min_dt_ms=320
  CHECK_EQ(out[5].rev, static_cast<uint16_t>(1));
  CHECK_EQ(out[5].min_dt_ms, static_cast<uint16_t>(320));
}

void test_ring_buffer_drop_oldest_wrap() {
  hamwheel::PulseCore core;

  // Generate 1,500 bins one minute at a time (60 bins beyond 1,440 capacity).
  for (uint32_t m = 1; m <= 1500; ++m) {
    // Record 1 pulse in bin m-1 so we can verify surviving records.
    const uint64_t t_pulse = static_cast<uint64_t>(m - 1) * 60000ULL + 1000ULL;
    CHECK(core.on_pulse(t_pulse));
    CHECK_EQ(core.tick(static_cast<uint64_t>(m) * 60000ULL), 1U);
  }

  CHECK_EQ(core.buffered_count(), hamwheel::kRingCapacity);
  CHECK_EQ(core.dropped_bins(), 60U);
  CHECK_EQ(core.last_seq(), 1500U);

  // Drain all 1,440 bins in 120-bin batches and confirm seq 61..1500 intact.
  hamwheel::BinRecord batch[hamwheel::kMaxBatchBins];
  uint32_t expected_seq = 61;
  size_t total_popped = 0;

  while (!core.empty()) {
    const auto meta = core.peek_batch(batch, hamwheel::kMaxBatchBins);
    CHECK_EQ(meta.count, hamwheel::kMaxBatchBins);
    CHECK_EQ(meta.start_seq, expected_seq);
    for (size_t i = 0; i < meta.count; ++i) {
      CHECK_EQ(batch[i].seq, expected_seq);
      CHECK_EQ(batch[i].end_ms, static_cast<uint64_t>(expected_seq) * 60000ULL);
      CHECK_EQ(batch[i].rev, static_cast<uint16_t>(1));
      ++expected_seq;
    }
    const size_t popped = core.ack(meta.end_seq);
    CHECK_EQ(popped, meta.count);
    total_popped += popped;
  }

  CHECK_EQ(total_popped, hamwheel::kRingCapacity);
  CHECK_EQ(expected_seq, 1501U);

  // Also test large time-jump fast-forward (> kRingCapacity idle minutes in a single tick).
  hamwheel::PulseCore jump_core;
  CHECK(jump_core.on_pulse(1000));
  const uint32_t finalized = jump_core.tick(3000ULL * 60000ULL);
  CHECK_EQ(finalized, 3000U);
  CHECK_EQ(jump_core.buffered_count(), hamwheel::kRingCapacity);
  CHECK_EQ(jump_core.dropped_bins(), 3000U - static_cast<uint32_t>(hamwheel::kRingCapacity));
  CHECK_EQ(jump_core.last_seq(), 3000U);

  const auto jmeta = jump_core.peek_batch(batch, 1);
  CHECK_EQ(jmeta.count, static_cast<size_t>(1));
  CHECK_EQ(jmeta.start_seq, 1561U);
  CHECK_EQ(batch[0].end_ms, 1561ULL * 60000ULL);
}

void test_ack_safe_pop_and_future_rejection() {
  hamwheel::PulseCore core;

  // Generate 5 bins (seq 1..5).
  CHECK_EQ(core.tick(5ULL * 60000ULL), 5U);
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(5));

  // ACK before peek_batch must be rejected (in_flight_end_seq == 0).
  CHECK_EQ(core.ack(1), static_cast<size_t>(0));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(5));

  // Peek first 3 bins (seq 1..3).
  hamwheel::BinRecord batch[3];
  const auto meta = core.peek_batch(batch, 3);
  CHECK_EQ(meta.count, static_cast<size_t>(3));
  CHECK_EQ(meta.start_seq, 1U);
  CHECK_EQ(meta.end_seq, 3U);
  CHECK_EQ(core.in_flight_end_seq(), 3U);

  // Future ack_seq (> in_flight_end_seq) must be rejected and pop 0!
  CHECK_EQ(core.ack(4), static_cast<size_t>(0));
  CHECK_EQ(core.ack(999), static_cast<size_t>(0));
  CHECK_EQ(core.ack(0), static_cast<size_t>(0));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(5));

  // Partial ACK (ack_seq = 2 <= 3) pops seq 1 and 2, keeps 3..5.
  CHECK_EQ(core.ack(2), static_cast<size_t>(2));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(3));
  CHECK_EQ(core.in_flight_end_seq(), 3U);

  // Duplicate ACK (ack_seq = 2 again) pops 0.
  CHECK_EQ(core.ack(2), static_cast<size_t>(0));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(3));

  // Completing in-flight ACK (ack_seq = 3) pops seq 3 and clears in_flight_end_seq.
  CHECK_EQ(core.ack(3), static_cast<size_t>(1));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(2));
  CHECK_EQ(core.in_flight_end_seq(), 0U);

  // Subsequent ACK without a new peek_batch is rejected.
  CHECK_EQ(core.ack(4), static_cast<size_t>(0));
  CHECK_EQ(core.buffered_count(), static_cast<size_t>(2));

  // Peek remaining 2 bins (seq 4..5) and ACK 5.
  const auto meta2 = core.peek_batch(batch, 3);
  CHECK_EQ(meta2.count, static_cast<size_t>(2));
  CHECK_EQ(meta2.start_seq, 4U);
  CHECK_EQ(meta2.end_seq, 5U);
  CHECK_EQ(core.ack(5), static_cast<size_t>(2));
  CHECK(core.empty());
}

void test_backoff_progression_and_jitter() {
  using hamwheel::PulseCore;

  CHECK_EQ(PulseCore::compute_backoff_ms(0, 0), 0U);
  CHECK_EQ(PulseCore::compute_backoff_ms(1, 0), 5000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(2, 0), 10000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(3, 0), 20000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(4, 0), 40000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(5, 0), 80000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(6, 0), 160000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(7, 0), 300000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(8, 0), 300000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(100, 0), 300000U);

  // Deterministic +/-10% jitter checks.
  CHECK_EQ(PulseCore::compute_backoff_ms(1, 500), 5250U);
  CHECK_EQ(PulseCore::compute_backoff_ms(1, -500), 4750U);
  CHECK_EQ(PulseCore::compute_backoff_ms(1, 1000), 5500U);
  CHECK_EQ(PulseCore::compute_backoff_ms(1, -1000), 4500U);
  // Cap is enforced even with positive jitter.
  CHECK_EQ(PulseCore::compute_backoff_ms(7, 1000), 300000U);
  CHECK_EQ(PulseCore::compute_backoff_ms(7, -1000), 270000U);

  // Stateful retry window checks.
  PulseCore core;
  CHECK(core.can_retry(0));
  CHECK_EQ(core.on_upload_failure(10000, 0), 5000U);
  CHECK_EQ(core.consecutive_failures(), 1U);
  CHECK(!core.can_retry(14999));
  CHECK(core.can_retry(15000));

  CHECK_EQ(core.on_upload_failure(15000, 0), 10000U);
  CHECK_EQ(core.consecutive_failures(), 2U);
  CHECK(!core.can_retry(24999));
  CHECK(core.can_retry(25000));

  core.on_upload_success();
  CHECK_EQ(core.consecutive_failures(), 0U);
  CHECK(core.can_retry(25000));
}

void test_json_serialization() {
  hamwheel::BinRecord bins[2];
  bins[0] = {86340000ULL, 1233U, 17U, 310U};
  bins[1] = {86400000ULL, 1234U, 0U, 0U};

  char buf[512];
  const size_t n = hamwheel::format_batch_json(
      buf, sizeof(buf), "wheel-01", "0.1.0", 86400123ULL, bins, 2);

  const char* expected =
      "{\"v\":1,\"device_id\":\"wheel-01\",\"fw\":\"0.1.0\",\"seq\":1234,"
      "\"now_ms\":86400123,\"bins\":["
      "{\"end_ms\":86340000,\"rev\":17,\"min_dt_ms\":310},"
      "{\"end_ms\":86400000,\"rev\":0,\"min_dt_ms\":null}]}";

  CHECK_EQ(n, std::strlen(expected));
  CHECK_EQ(std::strcmp(buf, expected), 0);

  // String escaping check.
  char esc_buf[512];
  const size_t esc_n = hamwheel::format_batch_json(
      esc_buf, sizeof(esc_buf), "wheel\"\\01", "0.1.0\n", 1000ULL, bins, 1);
  CHECK(esc_n > 0);
  CHECK(std::strstr(esc_buf, "\"device_id\":\"wheel\\\"\\\\01\"") != nullptr);
  CHECK(std::strstr(esc_buf, "\"fw\":\"0.1.0\\n\"") != nullptr);

  // Buffer-too-small check returns 0 and safely null-terminates.
  char tiny[16];
  CHECK_EQ(hamwheel::format_batch_json(tiny, sizeof(tiny), "wheel-01", "0.1.0", 1000ULL, bins, 1),
           static_cast<size_t>(0));
  CHECK_EQ(tiny[0], '\0');

  // Empty batch rejected.
  CHECK_EQ(hamwheel::format_batch_json(buf, sizeof(buf), "wheel-01", "0.1.0", 1000ULL, bins, 0),
           static_cast<size_t>(0));

  // 120-bin batch fits well inside 32 KB protocol payload limit.
  hamwheel::BinRecord full_batch[hamwheel::kMaxBatchBins];
  for (size_t i = 0; i < hamwheel::kMaxBatchBins; ++i) {
    full_batch[i] = {static_cast<uint64_t>(i + 1) * 60000ULL, static_cast<uint32_t>(i + 1), 120U,
                     250U};
  }
  char large_buf[16384];
  const size_t large_n = hamwheel::format_batch_json(
      large_buf, sizeof(large_buf), "wheel-01", "0.1.0", 7200000ULL, full_batch,
      hamwheel::kMaxBatchBins);
  CHECK(large_n > 0);
  CHECK(large_n < 32768U);
}

void test_zero_debounce_zero_dt() {
  hamwheel::PulseCore core(0, 60000);

  // Bin 0: dt == 0 after a valid dt (250 ms) must never overwrite min_dt_ms to 0 (null).
  CHECK(core.on_pulse(1000));
  CHECK(core.on_pulse(1250));  // dt = 250 ms
  CHECK(core.on_pulse(1250));  // dt = 0 ms -> accepted (debounce=0), must NOT clobber min_dt_ms=250
  CHECK_EQ(core.tick(60000), 1U);

  // Bin 1: only dt == 0 pulses (after >60s idle from 1250) keeps min_dt_ms == 0 (null).
  CHECK(core.on_pulse(70000));
  CHECK(core.on_pulse(70000));
  CHECK_EQ(core.tick(120000), 1U);

  // Bin 2: dt == 1 ms is valid when debounce == 0.
  CHECK(core.on_pulse(130000));
  CHECK(core.on_pulse(130001));  // dt = 1 ms
  CHECK(core.on_pulse(130001));  // dt = 0 ms -> must NOT clobber min_dt_ms=1
  CHECK_EQ(core.tick(180000), 1U);

  hamwheel::BinRecord out[4];
  const auto meta = core.peek_batch(out, 4);
  CHECK_EQ(meta.count, static_cast<size_t>(3));

  CHECK_EQ(out[0].rev, static_cast<uint16_t>(3));
  CHECK_EQ(out[0].min_dt_ms, static_cast<uint16_t>(250));

  CHECK_EQ(out[1].rev, static_cast<uint16_t>(2));
  CHECK_EQ(out[1].min_dt_ms, static_cast<uint16_t>(0));

  CHECK_EQ(out[2].rev, static_cast<uint16_t>(3));
  CHECK_EQ(out[2].min_dt_ms, static_cast<uint16_t>(1));
}

void test_uint64_max_wrap_guard_and_eviction() {
  hamwheel::PulseCore core(15, 60000);

  // Create 2 bins and mark them in-flight.
  CHECK(core.on_pulse(1000));
  CHECK_EQ(core.tick(120000), 2U);
  hamwheel::BinRecord tmp[2];
  const auto meta = core.peek_batch(tmp, 2);
  CHECK_EQ(meta.end_seq, 2U);
  CHECK_EQ(core.in_flight_end_seq(), 2U);

  // Tick to UINT64_MAX: must not wrap or infinite-loop, must clear in_flight_end_seq_,
  // and must saturate dropped_bins_ at UINT32_MAX.
  const uint64_t kMaxU64 = std::numeric_limits<uint64_t>::max();
  const uint32_t kMaxU32 = std::numeric_limits<uint32_t>::max();
  const uint32_t finalized = core.tick(kMaxU64);
  CHECK_EQ(finalized, kMaxU32);
  CHECK_EQ(core.buffered_count(), hamwheel::kRingCapacity);
  CHECK_EQ(core.dropped_bins(), kMaxU32);
  CHECK_EQ(core.in_flight_end_seq(), 0U);

  // Stale ACK for evicted in-flight batch must be rejected.
  CHECK_EQ(core.ack(2), static_cast<size_t>(0));

  // Subsequent tick at UINT64_MAX must be a safe no-op (0 finalized, no wraparound).
  CHECK_EQ(core.tick(kMaxU64), 0U);
  CHECK_EQ(core.buffered_count(), hamwheel::kRingCapacity);
}

}  // namespace

int main() {
  RUN_TEST(test_bin_record_size);
  RUN_TEST(test_debounce_boundary);
  RUN_TEST(test_window_boundary_half_open);
  RUN_TEST(test_min_dt_rules);
  RUN_TEST(test_ring_buffer_drop_oldest_wrap);
  RUN_TEST(test_ack_safe_pop_and_future_rejection);
  RUN_TEST(test_backoff_progression_and_jitter);
  RUN_TEST(test_json_serialization);
  RUN_TEST(test_zero_debounce_zero_dt);
  RUN_TEST(test_uint64_max_wrap_guard_and_eviction);

  std::printf("\nSummary: %d tests run, %d failures\n", g_tests_run, g_failures);
  return g_failures == 0 ? 0 : 1;
}
