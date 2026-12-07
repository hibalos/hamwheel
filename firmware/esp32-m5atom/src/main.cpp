#include <Arduino.h>
#include <ArduinoOTA.h>
#include <M5Unified.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <esp_crt_bundle.h>
#include <esp_http_client.h>
#include <esp_system.h>
#include <esp_timer.h>

#include <atomic>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>

#include "pulsecore.hpp"

#ifndef HAMWHEEL_FW_VERSION
#define HAMWHEEL_FW_VERSION "0.1.0"
#endif

namespace {

// -----------------------------------------------------------------------------
// Hardware & Protocol Constants
// -----------------------------------------------------------------------------
constexpr int kPinHallSensor = 32;  // Grove PORT.A white wire (active-low Hall output)
constexpr int kPinRgbLed = 27;      // Built-in WS2812/SK6812 RGB LED
constexpr int kPinButton = 39;      // Front button (input-only; external pull-up)

constexpr size_t kPulseQueueDepth = 64;
constexpr uint32_t kFactoryResetHoldMs = 5000;
constexpr uint32_t kHttpTimeoutMs = 10000;
constexpr uint32_t kWifiRetryIntervalMs = 15000;
constexpr size_t kJsonBufSize = 12288;  // 120 bins ~7 KB; well under 32 KB limit
constexpr size_t kRespBufSize = 512;

// Nocturnal-friendly dim LED level (~6% brightness; pulse blink stays OFF).
constexpr uint8_t kLedDim = 15;

constexpr char kNvsNamespace[] = "hwl_cfg";
constexpr char kUserAgent[] = "hamwheel-device/" HAMWHEEL_FW_VERSION " (esp32-m5atom)";

enum class LedState : uint8_t {
  Ok = 0,
  Buffering,
  WifiDisconnected,
  AuthError,
  ApSetup,
  OtaUpdating,
};

struct DeviceConfig {
  char wifi_ssid[65];
  char wifi_pass[65];
  char endpoint_url[193];
  char device_id[65];
  char device_token[129];
  char ota_pass[65];
};

struct HttpResponseBuf {
  char data[kRespBufSize];
  size_t len;
};

// -----------------------------------------------------------------------------
// Global Runtime State
// -----------------------------------------------------------------------------
DeviceConfig g_cfg{};
hamwheel::PulseCore g_pulse_core(hamwheel::kDefaultDebounceMs, hamwheel::kDefaultWindowMs);

QueueHandle_t g_pulse_queue = nullptr;
SemaphoreHandle_t g_core_mutex = nullptr;

std::atomic<LedState> g_led_state{LedState::WifiDisconnected};
std::atomic<bool> g_ap_mode{false};
std::atomic<bool> g_ota_active{false};
#ifdef HAMWHEEL_WOKWI_BENCH
std::atomic<bool> g_wokwi_bench_mode{false};
#endif

WebServer* g_ap_server = nullptr;
uint64_t g_ap_btn_press_ms = 0;

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------
uint64_t us_to_ms(int64_t ts_us) {
  return ts_us > 0 ? static_cast<uint64_t>(ts_us) / 1000ULL : 0ULL;
}

uint64_t monotonic_ms() {
  return us_to_ms(esp_timer_get_time());
}

bool is_https_url(const char* url) {
  return url != nullptr && std::strncmp(url, "https://", 8) == 0;
}

bool is_http_or_https_url(const char* url) {
  return url != nullptr &&
         (std::strncmp(url, "https://", 8) == 0 || std::strncmp(url, "http://", 7) == 0);
}

bool is_valid_device_id(const char* id) {
  if (id == nullptr || id[0] == '\0') {
    return false;
  }
  for (const char* p = id; *p != '\0'; ++p) {
    const char c = *p;
    const bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                    c == '.' || c == '_' || c == '-';
    if (!ok) {
      return false;
    }
  }
  return true;
}

bool config_is_complete(const DeviceConfig& cfg) {
  return cfg.wifi_ssid[0] != '\0' && is_http_or_https_url(cfg.endpoint_url) &&
         is_valid_device_id(cfg.device_id) && cfg.device_token[0] != '\0';
}

void copy_str(char* dst, size_t dst_cap, const String& src) {
  if (dst == nullptr || dst_cap == 0) {
    return;
  }
  const size_t n = src.length() < (dst_cap - 1U) ? src.length() : (dst_cap - 1U);
  std::memcpy(dst, src.c_str(), n);
  dst[n] = '\0';
}

#ifndef HAMWHEEL_WOKWI_BENCH
bool copy_str_exact(char* dst, size_t dst_cap, const String& src) {
  if (dst == nullptr || dst_cap == 0 || src.length() >= dst_cap) {
    return false;
  }
  const size_t n = src.length();
  std::memcpy(dst, src.c_str(), n);
  dst[n] = '\0';
  return true;
}
#endif

bool load_config(DeviceConfig& out) {
  std::memset(&out, 0, sizeof(out));
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, true)) {
    return false;
  }
  copy_str(out.wifi_ssid, sizeof(out.wifi_ssid), prefs.getString("wifi_ssid", ""));
  copy_str(out.wifi_pass, sizeof(out.wifi_pass), prefs.getString("wifi_pass", ""));
  copy_str(out.endpoint_url, sizeof(out.endpoint_url), prefs.getString("endpoint_url", ""));
  copy_str(out.device_id, sizeof(out.device_id), prefs.getString("device_id", ""));
  copy_str(out.device_token, sizeof(out.device_token), prefs.getString("device_token", ""));
  copy_str(out.ota_pass, sizeof(out.ota_pass), prefs.getString("ota_pass", ""));
  prefs.end();
  return config_is_complete(out);
}

#ifndef HAMWHEEL_WOKWI_BENCH
bool put_nvs_string(Preferences& prefs, const char* key, const char* val) {
  const size_t len = std::strlen(val);
  if (len == 0) {
    if (prefs.isKey(key)) {
      return prefs.remove(key);
    }
    return true;
  }
  return prefs.putString(key, val) == len;
}

bool save_config(const DeviceConfig& cfg) {
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, false)) {
    return false;
  }
  const bool ok = put_nvs_string(prefs, "wifi_ssid", cfg.wifi_ssid) &&
                  put_nvs_string(prefs, "wifi_pass", cfg.wifi_pass) &&
                  put_nvs_string(prefs, "endpoint_url", cfg.endpoint_url) &&
                  put_nvs_string(prefs, "device_id", cfg.device_id) &&
                  put_nvs_string(prefs, "device_token", cfg.device_token) &&
                  put_nvs_string(prefs, "ota_pass", cfg.ota_pass);
  if (!ok) {
    prefs.clear();
  }
  prefs.end();
  return ok;
}
#endif

void wipe_config_and_reboot() {
  Serial.println("[cfg] Factory reset triggered: clearing NVS and rebooting into AP mode...");
  Preferences prefs;
  if (prefs.begin(kNvsNamespace, false)) {
    prefs.clear();
    prefs.end();
  }
  neopixelWrite(kPinRgbLed, 0, 0, kLedDim);
  delay(300);
  ESP.restart();
}

// -----------------------------------------------------------------------------
// Dim Nocturnal-Friendly Status LED (GPIO27)
// -----------------------------------------------------------------------------
void update_led(uint64_t now_ms) {
  static uint8_t last_r = 255;
  static uint8_t last_g = 255;
  static uint8_t last_b = 255;

  uint8_t r = 0;
  uint8_t g = 0;
  uint8_t b = 0;

  const LedState state = g_led_state.load(std::memory_order_relaxed);
  switch (state) {
    case LedState::Ok:
      // Dim solid green
      g = kLedDim;
      break;
    case LedState::Buffering:
      // Dim yellow slow blink (1000 ms on / 1000 ms off)
      if ((now_ms % 2000ULL) < 1000ULL) {
        r = kLedDim;
        g = static_cast<uint8_t>(kLedDim * 3U / 4U);
      }
      break;
    case LedState::WifiDisconnected:
      // Dim red slow blink (1000 ms on / 1000 ms off)
      if ((now_ms % 2000ULL) < 1000ULL) {
        r = kLedDim;
      }
      break;
    case LedState::AuthError: {
      // Dim red double blink (200 on, 200 off, 200 on, 1400 off)
      const uint64_t phase = now_ms % 2000ULL;
      if (phase < 200ULL || (phase >= 400ULL && phase < 600ULL)) {
        r = kLedDim;
      }
      break;
    }
    case LedState::ApSetup:
      // Dim blue blink (500 ms on / 500 ms off)
      if ((now_ms % 1000ULL) < 500ULL) {
        b = kLedDim;
      }
      break;
    case LedState::OtaUpdating:
      // Dim cyan fast blink (150 ms on / 150 ms off)
      if ((now_ms % 300ULL) < 150ULL) {
        g = kLedDim;
        b = kLedDim;
      }
      break;
  }

  if (r != last_r || g != last_g || b != last_b) {
    neopixelWrite(kPinRgbLed, r, g, b);
    last_r = r;
    last_g = g;
    last_b = b;
  }
}

// -----------------------------------------------------------------------------
// Pulse ISR & High-Priority PulseTask
// -----------------------------------------------------------------------------
void IRAM_ATTR on_hall_falling() {
  // Push raw 64-bit microseconds without 64-bit division inside IRAM ISR.
  const int64_t ts_us = esp_timer_get_time();
  BaseType_t woken = pdFALSE;
  xQueueSendFromISR(g_pulse_queue, &ts_us, &woken);
  if (woken == pdTRUE) {
    portYIELD_FROM_ISR();
  }
}

void pulse_task(void* /*arg*/) {
  uint64_t btn_press_start_ms = 0;

  for (;;) {
    int64_t pulse_us = 0;
    const BaseType_t received = xQueueReceive(g_pulse_queue, &pulse_us, pdMS_TO_TICKS(50));

#ifdef HAMWHEEL_WOKWI_BENCH
    uint32_t bench_accepted = 0;
    uint32_t bench_rejected = 0;
#endif

    // Block with portMAX_DELAY so popped pulse timestamps are never dropped.
    if (xSemaphoreTake(g_core_mutex, portMAX_DELAY) == pdTRUE) {
      if (received == pdTRUE) {
        const bool accepted = g_pulse_core.on_pulse(us_to_ms(pulse_us));
#ifdef HAMWHEEL_WOKWI_BENCH
        accepted ? ++bench_accepted : ++bench_rejected;
#else
        (void)accepted;
#endif
        // Drain any additional queued pulse edges in a single lock acquisition.
        while (xQueueReceive(g_pulse_queue, &pulse_us, 0) == pdTRUE) {
          const bool next_accepted = g_pulse_core.on_pulse(us_to_ms(pulse_us));
#ifdef HAMWHEEL_WOKWI_BENCH
          next_accepted ? ++bench_accepted : ++bench_rejected;
#else
          (void)next_accepted;
#endif
        }
      }
      g_pulse_core.tick(monotonic_ms());
      xSemaphoreGive(g_core_mutex);
    }

    const uint64_t now = monotonic_ms();
#ifdef HAMWHEEL_WOKWI_BENCH
    if (bench_accepted > 0 || bench_rejected > 0) {
      Serial.printf("[wokwi] pulses accepted=%u debounced=%u at %llu ms\n",
                    static_cast<unsigned>(bench_accepted), static_cast<unsigned>(bench_rejected),
                    static_cast<unsigned long long>(now));
    }
#endif
    update_led(now);

    // Watch GPIO39 for a 5-second continuous hold to factory-reset NVS (ignored during OTA).
    if (!g_ota_active.load(std::memory_order_relaxed) && digitalRead(kPinButton) == LOW) {
      if (btn_press_start_ms == 0) {
        btn_press_start_ms = now;
      } else if ((now - btn_press_start_ms) >= kFactoryResetHoldMs) {
        wipe_config_and_reboot();
      }
    } else {
      btn_press_start_ms = 0;
    }
  }
}

// -----------------------------------------------------------------------------
// HTTP/TLS Client & Medium-Priority NetTask
// -----------------------------------------------------------------------------
esp_err_t http_event_handler(esp_http_client_event_t* evt) {
  if (evt == nullptr || evt->user_data == nullptr) {
    return ESP_OK;
  }
  auto* resp = static_cast<HttpResponseBuf*>(evt->user_data);
  if (evt->event_id == HTTP_EVENT_ON_DATA && evt->data != nullptr && evt->data_len > 0) {
    const size_t avail = (resp->len < (kRespBufSize - 1U)) ? (kRespBufSize - 1U - resp->len) : 0U;
    const size_t copy_len =
        static_cast<size_t>(evt->data_len) < avail ? static_cast<size_t>(evt->data_len) : avail;
    if (copy_len > 0) {
      std::memcpy(resp->data + resp->len, evt->data, copy_len);
      resp->len += copy_len;
      resp->data[resp->len] = '\0';
    }
  }
  return ESP_OK;
}

/// Minimal zero-allocation extractor for `"ack_seq": <uint32>` in JSON response.
bool parse_ack_seq(const char* json, uint32_t& out_ack_seq) {
  if (json == nullptr) {
    return false;
  }
  const char* key = std::strstr(json, "\"ack_seq\"");
  if (key == nullptr) {
    return false;
  }
  const char* p = key + 9;  // strlen("\"ack_seq\"")
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') {
    ++p;
  }
  if (*p != ':') {
    return false;
  }
  ++p;
  while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n') {
    ++p;
  }
  if (*p < '0' || *p > '9') {
    return false;
  }
  errno = 0;
  char* end_ptr = nullptr;
  const unsigned long long val = std::strtoull(p, &end_ptr, 10);
  if (end_ptr == p || errno != 0 || val > static_cast<unsigned long long>(UINT32_MAX)) {
    return false;
  }
  const char delim = *end_ptr;
  if (delim != '\0' && delim != ',' && delim != '}' && delim != ' ' && delim != '\t' &&
      delim != '\r' && delim != '\n') {
    return false;
  }
  out_ack_seq = static_cast<uint32_t>(val);
  return true;
}

bool sntp_is_synced() {
  // Valid wall-clock time (>= 2023-11-14) ensures TLS certificate validity checks work.
  return std::time(nullptr) >= 1700000000L;
}

void setup_ota_if_configured() {
  if (g_cfg.ota_pass[0] == '\0') {
    Serial.println("[ota] Disabled (no ota_pass configured).");
    return;
  }
  ArduinoOTA.setHostname(g_cfg.device_id);
  ArduinoOTA.setPassword(g_cfg.ota_pass);
  ArduinoOTA.onStart([]() {
    g_ota_active.store(true, std::memory_order_relaxed);
    detachInterrupt(digitalPinToInterrupt(kPinHallSensor));
    g_led_state.store(LedState::OtaUpdating, std::memory_order_relaxed);
    Serial.println("[ota] Update started.");
  });
  ArduinoOTA.onEnd([]() {
    g_ota_active.store(false, std::memory_order_relaxed);
    Serial.println("[ota] Update finished.");
  });
  ArduinoOTA.onError([](ota_error_t err) {
    attachInterrupt(digitalPinToInterrupt(kPinHallSensor), on_hall_falling, FALLING);
    g_ota_active.store(false, std::memory_order_relaxed);
    Serial.printf("[ota] Error code: %u\n", static_cast<unsigned>(err));
  });
  ArduinoOTA.begin();
  Serial.println("[ota] Enabled (LAN password-protected).");
}

int32_t random_jitter_permille() {
  // Map uniform random value into [-1000, 1000] for +/-10% backoff jitter.
  return static_cast<int32_t>(esp_random() % 2001U) - 1000;
}

void net_task(void* /*arg*/) {
  static hamwheel::BinRecord batch_buf[hamwheel::kMaxBatchBins];
  static char json_buf[kJsonBufSize];
  static char auth_header[144];
  static HttpResponseBuf resp_buf{};

  std::snprintf(auth_header, sizeof(auth_header), "Bearer %s", g_cfg.device_token);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(g_cfg.wifi_ssid, g_cfg.wifi_pass);

  uint64_t last_wifi_attempt_ms = monotonic_ms();
  bool sntp_started = false;
  bool ota_started = false;
  esp_http_client_handle_t http_client = nullptr;

  auto reset_http_client = [&http_client]() {
    if (http_client != nullptr) {
      esp_http_client_cleanup(http_client);
      http_client = nullptr;
    }
  };

  for (;;) {
    const uint64_t now = monotonic_ms();

    if (WiFi.status() != WL_CONNECTED) {
      reset_http_client();
      if (!g_ota_active.load(std::memory_order_relaxed)) {
        g_led_state.store(LedState::WifiDisconnected, std::memory_order_relaxed);
      }
      if ((now - last_wifi_attempt_ms) >= kWifiRetryIntervalMs) {
        Serial.println("[wifi] Reconnecting...");
        WiFi.disconnect(false, false);
        WiFi.begin(g_cfg.wifi_ssid, g_cfg.wifi_pass);
        last_wifi_attempt_ms = now;
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    if (!sntp_started) {
      // SNTP is used solely for TLS certificate expiration verification.
      configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
      sntp_started = true;
      Serial.printf("[wifi] Connected (IP: %s). Syncing SNTP for TLS...\n",
                    WiFi.localIP().toString().c_str());
    }

    if (!ota_started) {
      setup_ota_if_configured();
      ota_started = true;
    }

    if (g_cfg.ota_pass[0] != '\0') {
      ArduinoOTA.handle();
    }

    if (g_ota_active.load(std::memory_order_relaxed)) {
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }

    // For HTTPS endpoints, wait for valid SNTP time so TLS cert checks pass.
    if (is_https_url(g_cfg.endpoint_url) && !sntp_is_synced()) {
      g_led_state.store(LedState::Buffering, std::memory_order_relaxed);
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    // Peek next batch under short mutex lock.
    hamwheel::BatchMeta meta{0, 0, 0};
    bool ready_to_send = false;
    size_t buffered = 0;

    if (xSemaphoreTake(g_core_mutex, pdMS_TO_TICKS(20)) == pdTRUE) {
      buffered = g_pulse_core.buffered_count();
      if (buffered > 0 && g_pulse_core.can_retry(now)) {
        meta = g_pulse_core.peek_batch(batch_buf, hamwheel::kMaxBatchBins);
        ready_to_send = (meta.count > 0);
      }
      xSemaphoreGive(g_core_mutex);
    }

    if (!ready_to_send) {
      if (buffered == 0 && g_led_state.load(std::memory_order_relaxed) != LedState::AuthError) {
        g_led_state.store(LedState::Ok, std::memory_order_relaxed);
      }
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }

    // Always sample fresh monotonic now_ms right before every upload / retry.
    const uint64_t send_now_ms = monotonic_ms();
    const size_t json_len = hamwheel::format_batch_json(
        json_buf, sizeof(json_buf), g_cfg.device_id, HAMWHEEL_FW_VERSION, send_now_ms, batch_buf,
        meta.count);

    if (json_len == 0) {
      Serial.println("[net] Failed to serialize batch JSON.");
      vTaskDelay(pdMS_TO_TICKS(1000));
      continue;
    }

    if (http_client == nullptr) {
      esp_http_client_config_t http_cfg{};
      http_cfg.url = g_cfg.endpoint_url;
      http_cfg.method = HTTP_METHOD_POST;
      http_cfg.timeout_ms = kHttpTimeoutMs;
      http_cfg.keep_alive_enable = true;
      http_cfg.disable_auto_redirect = true;  // Never forward Authorization header on 30x redirects
      http_cfg.crt_bundle_attach = esp_crt_bundle_attach;  // TLS 1.2+ verified via ESP bundle
      http_cfg.event_handler = http_event_handler;
      http_cfg.user_data = &resp_buf;

      http_client = esp_http_client_init(&http_cfg);
      if (http_client == nullptr) {
        Serial.println("[net] esp_http_client_init failed.");
        vTaskDelay(pdMS_TO_TICKS(2000));
        continue;
      }
    }

    resp_buf.len = 0;
    resp_buf.data[0] = '\0';

    esp_http_client_set_url(http_client, g_cfg.endpoint_url);
    esp_http_client_set_method(http_client, HTTP_METHOD_POST);
    esp_http_client_set_header(http_client, "Content-Type", "application/json");
    esp_http_client_set_header(http_client, "Authorization", auth_header);
    esp_http_client_set_header(http_client, "User-Agent", kUserAgent);
    esp_http_client_set_post_field(http_client, json_buf, static_cast<int>(json_len));

    const esp_err_t err = esp_http_client_perform(http_client);
    const int status = (err == ESP_OK) ? esp_http_client_get_status_code(http_client) : -1;

    uint32_t ack_seq = 0;
    if (err == ESP_OK && status == 200 && parse_ack_seq(resp_buf.data, ack_seq)) {
      size_t popped = 0;
      size_t remaining = 0;
      uint32_t backoff_ms = 0;
      bool mutex_acquired = false;
      if (xSemaphoreTake(g_core_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        mutex_acquired = true;
        popped = g_pulse_core.ack(ack_seq);
        if (popped > 0) {
          g_pulse_core.on_upload_success();
        } else {
          backoff_ms = g_pulse_core.on_upload_failure(monotonic_ms(), random_jitter_permille());
        }
        remaining = g_pulse_core.buffered_count();
        xSemaphoreGive(g_core_mutex);
      }

      if (mutex_acquired && popped > 0) {
        Serial.printf("[net] POST ok (bins=%u, ack_seq=%u, popped=%u, remaining=%u, heap=%u)\n",
                      static_cast<unsigned>(meta.count), static_cast<unsigned>(ack_seq),
                      static_cast<unsigned>(popped), static_cast<unsigned>(remaining),
                      static_cast<unsigned>(esp_get_free_heap_size()));
        g_led_state.store(remaining == 0 ? LedState::Ok : LedState::Buffering,
                          std::memory_order_relaxed);
        // Short pause before draining next backlog batch if any remain.
        vTaskDelay(pdMS_TO_TICKS(remaining > 0 ? 100 : 250));
      } else {
        if (!mutex_acquired && xSemaphoreTake(g_core_mutex, portMAX_DELAY) == pdTRUE) {
          backoff_ms = g_pulse_core.on_upload_failure(monotonic_ms(), random_jitter_permille());
          xSemaphoreGive(g_core_mutex);
        }
        Serial.printf(
            "[net] POST ack rejected or lock timeout (ack_seq=%u, popped=%u); backing off for %u ms.\n",
            static_cast<unsigned>(ack_seq), static_cast<unsigned>(popped),
            static_cast<unsigned>(backoff_ms));
        g_led_state.store(LedState::Buffering, std::memory_order_relaxed);
        vTaskDelay(pdMS_TO_TICKS(250));
      }
    } else {
      if (err != ESP_OK) {
        Serial.printf("[net] POST transport error: %s\n", esp_err_to_name(err));
        reset_http_client();
      } else {
        Serial.printf("[net] POST failed: HTTP %d\n", status);
        if (status >= 500 || status < 0) {
          reset_http_client();
        }
      }

      uint32_t backoff_ms = 0;
      if (xSemaphoreTake(g_core_mutex, portMAX_DELAY) == pdTRUE) {
        backoff_ms = g_pulse_core.on_upload_failure(monotonic_ms(), random_jitter_permille());
        xSemaphoreGive(g_core_mutex);
      }
      Serial.printf("[net] Backing off for %u ms.\n", static_cast<unsigned>(backoff_ms));

      if (status == 401 || status == 403) {
        g_led_state.store(LedState::AuthError, std::memory_order_relaxed);
      } else {
        g_led_state.store(LedState::Buffering, std::memory_order_relaxed);
      }
      vTaskDelay(pdMS_TO_TICKS(250));
    }
  }
}

// -----------------------------------------------------------------------------
// First-Boot AP Provisioning Portal (192.168.4.1)
// -----------------------------------------------------------------------------
#ifndef HAMWHEEL_WOKWI_BENCH
const char kSetupHtml[] = R"HTML(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hamwheel Device Setup</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 440px; margin: 24px auto; padding: 0 16px; color: #1f2937; }
  h1 { font-size: 1.35rem; margin-bottom: 0.25rem; }
  p { color: #4b5563; font-size: 0.9rem; }
  label { display: block; margin-top: 12px; font-weight: 600; font-size: 0.9rem; }
  input { width: 100%; box-sizing: border-box; padding: 8px; margin-top: 4px; border: 1px solid #d1d5db; border-radius: 6px; }
  button { margin-top: 18px; width: 100%; padding: 10px; background: #2563eb; color: #fff; border: 0; border-radius: 6px; font-size: 1rem; cursor: pointer; }
</style>
</head>
<body>
  <h1>Hamwheel Setup</h1>
  <p>Configure Wi-Fi and telemetry endpoint. Credentials are saved locally in NVS.</p>
  <form method="POST" action="/save">
    <label for="wifi_ssid">Wi-Fi SSID *</label>
    <input id="wifi_ssid" name="wifi_ssid" required maxlength="64" autocomplete="off">

    <label for="wifi_pass">Wi-Fi Password</label>
    <input id="wifi_pass" name="wifi_pass" type="password" maxlength="64" autocomplete="off">

    <label for="endpoint_url">Endpoint URL (https://.../api/v1/bins) *</label>
    <input id="endpoint_url" name="endpoint_url" required maxlength="192" placeholder="https://example.workers.dev/api/v1/bins">

    <label for="device_id">Device ID *</label>
    <input id="device_id" name="device_id" required maxlength="64" placeholder="wheel-01">

    <label for="device_token">Device Bearer Token *</label>
    <input id="device_token" name="device_token" type="password" required maxlength="128" autocomplete="off">

    <label for="ota_pass">LAN OTA Password (optional; leave blank to disable OTA)</label>
    <input id="ota_pass" name="ota_pass" type="password" maxlength="64" autocomplete="off">

    <button type="submit">Save &amp; Reboot</button>
  </form>
</body>
</html>)HTML";

void start_ap_provisioning() {
  g_ap_mode.store(true, std::memory_order_relaxed);
  g_led_state.store(LedState::ApSetup, std::memory_order_relaxed);

  // Read factory eFuse MAC before WiFi.mode() so the SSID suffix is always valid.
  const uint64_t efuse_mac = ESP.getEfuseMac();
  const uint8_t mac4 = static_cast<uint8_t>((efuse_mac >> 32) & 0xFFU);
  const uint8_t mac5 = static_cast<uint8_t>((efuse_mac >> 40) & 0xFFU);
  char ap_ssid[32];
  std::snprintf(ap_ssid, sizeof(ap_ssid), "HamWheel-Setup-%02X%02X", mac4, mac5);

  WiFi.mode(WIFI_AP);
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1),
                    IPAddress(255, 255, 255, 0));
  WiFi.softAP(ap_ssid);

  Serial.printf("[ap] Setup AP started: SSID=%s IP=%s\n", ap_ssid,
                WiFi.softAPIP().toString().c_str());

  g_ap_server = new WebServer(80);
  g_ap_server->on("/", HTTP_GET, []() { g_ap_server->send(200, "text/html", kSetupHtml); });

  g_ap_server->on("/save", HTTP_POST, []() {
    DeviceConfig next{};
    if (!copy_str_exact(next.wifi_ssid, sizeof(next.wifi_ssid), g_ap_server->arg("wifi_ssid")) ||
        !copy_str_exact(next.wifi_pass, sizeof(next.wifi_pass), g_ap_server->arg("wifi_pass")) ||
        !copy_str_exact(next.endpoint_url, sizeof(next.endpoint_url),
                        g_ap_server->arg("endpoint_url")) ||
        !copy_str_exact(next.device_id, sizeof(next.device_id), g_ap_server->arg("device_id")) ||
        !copy_str_exact(next.device_token, sizeof(next.device_token),
                        g_ap_server->arg("device_token")) ||
        !copy_str_exact(next.ota_pass, sizeof(next.ota_pass), g_ap_server->arg("ota_pass"))) {
      g_ap_server->send(400, "text/plain", "One or more fields exceed the maximum allowed length.");
      return;
    }

    if (!is_valid_device_id(next.device_id)) {
      g_ap_server->send(400, "text/plain",
                        "Invalid device_id (allowed characters: a-z, A-Z, 0-9, '.', '_', '-').");
      return;
    }

    if (!config_is_complete(next)) {
      g_ap_server->send(
          400, "text/plain",
          "Missing required fields or invalid endpoint URL (must start with http:// or https://).");
      return;
    }

    if (!save_config(next)) {
      g_ap_server->send(500, "text/plain", "Failed to save configuration to NVS.");
      return;
    }

    g_ap_server->send(200, "text/html",
                      "<!doctype html><html><body><h2>Saved!</h2>"
                      "<p>Rebooting into normal telemetry mode...</p></body></html>");
    delay(1000);
    ESP.restart();
  });

  g_ap_server->begin();
}
#endif  // !HAMWHEEL_WOKWI_BENCH

}  // namespace

void setup() {
  auto m5cfg = M5.config();
  m5cfg.serial_baudrate = 115200;
  M5.begin(m5cfg);

  Serial.printf("\n=== hamwheel esp32-m5atom v%s ===\n", HAMWHEEL_FW_VERSION);

  pinMode(kPinHallSensor, INPUT_PULLUP);
  pinMode(kPinButton, INPUT);  // GPIO39 is input-only; uses external pull-up.
  neopixelWrite(kPinRgbLed, 0, 0, 0);

#ifdef HAMWHEEL_WOKWI_BENCH
  const bool has_config = load_config(g_cfg);
  if (!has_config) {
    g_wokwi_bench_mode.store(true, std::memory_order_relaxed);
    g_led_state.store(LedState::Ok, std::memory_order_relaxed);
    Serial.println(
        "[wokwi] Bench mode active (no NVS config): starting GPIO32 ISR + PulseTask offline.");
  } else {
    Serial.printf("[cfg] Loaded config for device_id=%s\n", g_cfg.device_id);
  }
#else
  if (!load_config(g_cfg)) {
    Serial.println("[cfg] Incomplete or missing NVS config; entering AP setup mode.");
    start_ap_provisioning();
    return;
  }
  Serial.printf("[cfg] Loaded config for device_id=%s\n", g_cfg.device_id);
#endif

  g_pulse_queue = xQueueCreate(kPulseQueueDepth, sizeof(int64_t));
  g_core_mutex = xSemaphoreCreateMutex();
  if (g_pulse_queue == nullptr || g_core_mutex == nullptr) {
    Serial.println("[sys] Failed to allocate FreeRTOS primitives; restarting.");
    delay(2000);
    ESP.restart();
  }

  attachInterrupt(digitalPinToInterrupt(kPinHallSensor), on_hall_falling, FALLING);

  xTaskCreatePinnedToCore(pulse_task, "PulseTask", 4096, nullptr, 5, nullptr, 1);
#ifdef HAMWHEEL_WOKWI_BENCH
  if (has_config) {
    xTaskCreatePinnedToCore(net_task, "NetTask", 8192, nullptr, 2, nullptr, 0);
  }
#else
  xTaskCreatePinnedToCore(net_task, "NetTask", 8192, nullptr, 2, nullptr, 0);
#endif
}

void loop() {
  if (g_ap_mode.load(std::memory_order_relaxed)) {
    if (g_ap_server != nullptr) {
      g_ap_server->handleClient();
    }
    const uint64_t now = monotonic_ms();
    update_led(now);

    if (digitalRead(kPinButton) == LOW) {
      if (g_ap_btn_press_ms == 0) {
        g_ap_btn_press_ms = now;
      } else if ((now - g_ap_btn_press_ms) >= kFactoryResetHoldMs) {
        wipe_config_and_reboot();
      }
    } else {
      g_ap_btn_press_ms = 0;
    }
    delay(10);
    return;
  }

#ifdef HAMWHEEL_WOKWI_BENCH
  if (g_wokwi_bench_mode.load(std::memory_order_relaxed)) {
    static hamwheel::BinRecord bench_batch[hamwheel::kMaxBatchBins];
    static char bench_json[kJsonBufSize];
    hamwheel::BatchMeta meta{0, 0, 0};
    if (xSemaphoreTake(g_core_mutex, pdMS_TO_TICKS(50)) == pdTRUE) {
      if (g_pulse_core.buffered_count() > 0) {
        meta = g_pulse_core.peek_batch(bench_batch, hamwheel::kMaxBatchBins);
        if (meta.count > 0) {
          g_pulse_core.ack(meta.end_seq);
        }
      }
      xSemaphoreGive(g_core_mutex);
    }
    if (meta.count > 0) {
      const size_t n = hamwheel::format_batch_json(
          bench_json, sizeof(bench_json), "wokwi-bench", HAMWHEEL_FW_VERSION, monotonic_ms(),
          bench_batch, meta.count);
      if (n > 0) {
        Serial.printf("[wokwi] Finalized bin batch: %s\n", bench_json);
      }
    }
    vTaskDelay(pdMS_TO_TICKS(500));
    return;
  }
#endif

  // Normal operation is driven by PulseTask and NetTask.
  vTaskDelay(pdMS_TO_TICKS(1000));
}
