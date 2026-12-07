import { isValidTimeZone } from '../../core/time.js';
import { NON_MEDICAL_DISCLAIMER, type AlertItem } from '../../core/types.js';

export type DashboardLang = 'en' | 'ja';

export const COMMON_TIMEZONES: readonly string[] = [
  'UTC',
  'Asia/Tokyo',
  'Asia/Seoul',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Australia/Sydney',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
];

export function resolveDashboardTimeZone(input: {
  queryTz?: string | null;
  cookieTz?: string | null;
  defaultTz: string;
}): string {
  if (isValidTimeZone(input.queryTz)) return input.queryTz.trim();
  if (isValidTimeZone(input.cookieTz)) return input.cookieTz.trim();
  if (isValidTimeZone(input.defaultTz)) return input.defaultTz.trim();
  return 'UTC';
}

export function normalizeLang(value: string | null | undefined): DashboardLang | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  if (lower === 'ja' || lower.startsWith('ja-')) return 'ja';
  if (lower === 'en' || lower.startsWith('en-')) return 'en';
  return null;
}

/**
 * Resolve UI language in priority order:
 * 1. Explicit `?lang=en|ja` query param
 * 2. Saved `hamwheel_lang` cookie
 * 3. Browser `Accept-Language` header (`ja` if Japanese appears before English)
 * 4. Default `'en'`
 */
export function resolveDashboardLang(input: {
  queryLang?: string | null;
  cookieLang?: string | null;
  acceptLanguage?: string | null;
}): DashboardLang {
  const fromQuery = normalizeLang(input.queryLang);
  if (fromQuery) return fromQuery;

  const fromCookie = normalizeLang(input.cookieLang);
  if (fromCookie) return fromCookie;

  if (input.acceptLanguage) {
    const candidates: Array<{ lang: DashboardLang; q: number; order: number }> = [];
    const tokens = input.acceptLanguage.split(',');
    for (let i = 0; i < tokens.length; i++) {
      const parts = tokens[i].split(';').map((p) => p.trim());
      const parsed = normalizeLang(parts[0]);
      if (!parsed) continue;

      let q = 1.0;
      let validQ = true;
      for (let j = 1; j < parts.length; j++) {
        const param = parts[j].toLowerCase();
        if (param.startsWith('q=')) {
          const num = Number(param.slice(2).trim());
          if (!Number.isFinite(num) || num < 0 || num > 1) {
            validQ = false;
          } else {
            q = num;
          }
        }
      }
      if (!validQ || q <= 0) continue;
      candidates.push({ lang: parsed, q, order: i });
    }
    candidates.sort((a, b) => b.q - a.q || a.order - b.order);
    if (candidates.length > 0) {
      return candidates[0].lang;
    }
  }

  return 'en';
}

export interface UiStrings {
  pageTitle: string;
  loginPageTitle: string;
  subtitle: string;
  selectDeviceAria: string;
  selectTimezoneAria: string;
  languageSwitchAria: string;
  themeToggleAria: string;
  showPasswordAria: string;
  applyButton: string;
  signOut: string;
  loginHeading: string;
  loginSubtitle: string;
  viewerTokenLabel: string;
  signIn: string;
  invalidToken: string;
  activityAlerts: (count: number) => string;
  latestDayHeading: (day: string, tz: string) => string;
  distanceLabel: string;
  revUnit: string;
  activeTimeLabel: string;
  minUnit: string;
  sessionsUnit: (count: number) => string;
  maxSpeedLabel: string;
  noValidSpeed: string;
  baselineLabel: string;
  baselineSub: (prevPct: string) => string;
  noTelemetryHeading: string;
  /** Legacy HTML form (contains `<code>`); kept for `getUiStrings()` compatibility, not rendered by the React views. */
  noTelemetryBody: string;
  /** Rendered as `{noTelemetryBefore}<code>POST /api/v1/bins</code>{noTelemetryAfter}`. */
  noTelemetryBefore: string;
  noTelemetryAfter: string;
  sevenDayHeading: string;
  sevenDayAria: string;
  sevenDayEmpty: string;
  /** Appended to the tooltip of bars for days with activity alerts (non-colour cue). */
  alertBarLabel: string;
  medianLabel: (meters: number) => string;
  heatmapHeading: (cutoffHour: number) => string;
  heatmapAria: string;
  hourTick: (hh: string) => string;
  deviceHealthHeading: string;
  online: string;
  offline: string;
  fwLabel: string;
  unknown: string;
  wheelLabel: string;
  cutoffLabel: string;
  lastSeenLabel: string;
  never: string;
  agoLt1m: string;
  agoMin: (m: number) => string;
  agoHourMin: (h: number, m: number) => string;
  disclaimer: string;
  formatAlertMessage: (alert: AlertItem) => string;
}

const STRINGS: Record<DashboardLang, UiStrings> = {
  en: {
    pageTitle: 'Hamwheel · Exercise Wheel Telemetry',
    loginPageTitle: 'Hamwheel · Sign In',
    subtitle: 'Hamster exercise wheel telemetry',
    selectDeviceAria: 'Select device',
    selectTimezoneAria: 'Select timezone',
    languageSwitchAria: 'Language',
    themeToggleAria: 'Toggle light/dark theme',
    showPasswordAria: 'Show token',
    applyButton: 'Apply',
    signOut: 'Sign Out',
    loginHeading: 'Hamwheel Dashboard',
    loginSubtitle: 'Enter the configured viewer token to inspect wheel telemetry.',
    viewerTokenLabel: 'Viewer Token',
    signIn: 'Sign In',
    invalidToken: 'Invalid viewer token. Please try again.',
    activityAlerts: (count) => `Activity Alerts (${count})`,
    latestDayHeading: (day, tz) => `Latest Logical Day · ${day} (${tz})`,
    distanceLabel: 'Distance',
    revUnit: 'rev',
    activeTimeLabel: 'Active Time',
    minUnit: 'min',
    sessionsUnit: (count) => `${count} ${count === 1 ? 'session' : 'sessions'}`,
    maxSpeedLabel: 'Max Speed',
    noValidSpeed: 'no valid speed',
    baselineLabel: 'Baseline',
    baselineSub: (prevPct) => `vs 7d median · prev day ${prevPct}`,
    noTelemetryHeading: 'No Telemetry Yet',
    noTelemetryBody:
      'Post 1-minute bins to <code>POST /api/v1/bins</code> or run the Python simulator to see daily metrics here.',
    noTelemetryBefore: 'Post 1-minute bins to ',
    noTelemetryAfter: ' or run the Python simulator to see daily metrics here.',
    sevenDayHeading: '7-Day Distance Trend (meters)',
    sevenDayAria: '7-day distance bar chart',
    sevenDayEmpty: 'No daily summaries recorded yet. Run the simulator or daily cron to populate.',
    alertBarLabel: 'Activity alert',
    medianLabel: (meters) => `7d median: ${meters} m`,
    heatmapHeading: (cutoffHour) =>
      cutoffHour === 0
        ? '24-Hour Activity Heatmap (00:00–24:00)'
        : `24-Hour Activity Heatmap (starting at ${String(cutoffHour).padStart(2, '0')}:00)`,
    heatmapAria: '24-hour activity heatmap',
    hourTick: (hh) => `${hh}h`,
    deviceHealthHeading: 'Device Health',
    online: 'Online',
    offline: 'Offline',
    fwLabel: 'FW',
    unknown: 'unknown',
    wheelLabel: 'Wheel',
    cutoffLabel: 'Cutoff',
    lastSeenLabel: 'Last seen',
    never: 'Never',
    agoLt1m: '<1m ago',
    agoMin: (m) => `${m}m ago`,
    agoHourMin: (h, m) => `${h}h ${m}m ago`,
    disclaimer: NON_MEDICAL_DISCLAIMER,
    formatAlertMessage: (alert) => alert.message,
  },
  ja: {
    pageTitle: 'Hamwheel · 回し車テレメトリ',
    loginPageTitle: 'Hamwheel · ログイン',
    subtitle: 'ハムスター向け 回し車活動量テレメトリ',
    selectDeviceAria: 'デバイス選択',
    selectTimezoneAria: 'タイムゾーン選択',
    languageSwitchAria: '言語切り替え',
    themeToggleAria: 'ライト／ダーク表示の切り替え',
    showPasswordAria: 'トークンを表示',
    applyButton: '適用',
    signOut: 'ログアウト',
    loginHeading: 'Hamwheel ダッシュボード',
    loginSubtitle: '閲覧用トークンを入力して回し車の記録を確認します。',
    viewerTokenLabel: '閲覧トークン',
    signIn: 'ログイン',
    invalidToken: 'トークンが正しくありません。もう一度お試しください。',
    activityAlerts: (count) => `活動アラート (${count}件)`,
    latestDayHeading: (day, tz) => `最新集計日 · ${day} (${tz})`,
    distanceLabel: '走行距離',
    revUnit: '回転',
    activeTimeLabel: '活動時間',
    minUnit: '分',
    sessionsUnit: (count) => `${count} セッション`,
    maxSpeedLabel: '最高速度',
    noValidSpeed: '有効な速度なし',
    baselineLabel: '7日中央値比',
    baselineSub: (prevPct) => `前7日中央値比 · 前日比 ${prevPct}`,
    noTelemetryHeading: 'まだデータがありません',
    noTelemetryBody:
      '<code>POST /api/v1/bins</code> へ 1 分ビンを送信するか、Python シミュレーターを実行すると日次データが表示されます。',
    noTelemetryBefore: '',
    noTelemetryAfter: ' へ 1 分ビンを送信するか、Python シミュレーターを実行すると日次データが表示されます。',
    sevenDayHeading: '過去 7 日間の走行距離推移 (m)',
    sevenDayAria: '過去7日間の走行距離棒グラフ',
    sevenDayEmpty: '日次サマリーがまだありません。シミュレーターまたは日次 Cron を実行してください。',
    alertBarLabel: '活動アラートあり',
    medianLabel: (meters) => `7日中央値: ${meters} m`,
    heatmapHeading: (cutoffHour) =>
      cutoffHour === 0
        ? '24時間 活動ヒートマップ (00:00–24:00)'
        : `24時間 活動ヒートマップ (${String(cutoffHour).padStart(2, '0')}:00 起点)`,
    heatmapAria: '24時間活動ヒートマップ',
    hourTick: (hh) => `${hh}時`,
    deviceHealthHeading: 'デバイス稼働状況',
    online: 'オンライン',
    offline: 'オフライン',
    fwLabel: 'FW',
    unknown: '不明',
    wheelLabel: '走行面径',
    cutoffLabel: '日次区切り',
    lastSeenLabel: '最終受信',
    never: '未受信',
    agoLt1m: '1分未満前',
    agoMin: (m) => `${m}分前`,
    agoHourMin: (h, m) => `${h}時間${m}分前`,
    disclaimer: '※本データは観察の参考情報であり、獣医学的な診断ではありません。異変を感じた場合は獣医師にご相談ください。',
    formatAlertMessage: (alert) => {
      const d = alert.details ?? {};
      if (
        alert.code === 'low_activity' &&
        typeof d.distance_m === 'number' &&
        typeof d.ratio_pct === 'number' &&
        typeof d.median_7d_m === 'number'
      ) {
        return `走行距離 (${d.distance_m} m) が前7日中央値 (${d.median_7d_m} m) の ${d.ratio_pct}% に低下しています。`;
      }
      if (
        alert.code === 'high_spike' &&
        typeof d.distance_m === 'number' &&
        typeof d.ratio_pct === 'number' &&
        typeof d.median_7d_m === 'number'
      ) {
        return `走行距離 (${d.distance_m} m) が前7日中央値 (${d.median_7d_m} m) の ${d.ratio_pct}% です（センサー誤検知の可能性を確認してください）。`;
      }
      if (alert.code === 'offline' && typeof d.minutes_since_last_seen === 'number') {
        return `${d.minutes_since_last_seen} 分間データを受信していません。電源や Wi-Fi を確認してください。`;
      }
      return alert.message;
    },
  },
};

export function getUiStrings(lang: DashboardLang): UiStrings {
  return STRINGS[lang];
}

export function formatPct(value: number | null): string {
  if (value === null) return '—';
  return `${value.toFixed(1)}%`;
}

export function formatTimestampInZone(epochSec: number, timeZone: string): string {
  try {
    const formatted = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(epochSec * 1000));
    return `${formatted} ${timeZone}`;
  } catch {
    return new Date(epochSec * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  }
}

export function formatLastSeen(
  lastRecvTs: number | null,
  minsAgo: number | null,
  timeZone: string,
  t: UiStrings,
): string {
  if (lastRecvTs === null) return t.never;
  const formatted = formatTimestampInZone(lastRecvTs, timeZone);
  if (minsAgo === null) return formatted;
  if (minsAgo < 1) return `${formatted} (${t.agoLt1m})`;
  if (minsAgo < 60) return `${formatted} (${t.agoMin(minsAgo)})`;
  const hours = Math.floor(minsAgo / 60);
  const rem = minsAgo % 60;
  return `${formatted} (${t.agoHourMin(hours, rem)})`;
}

export function buildLangUrl(lang: DashboardLang, deviceId?: string, timeZone?: string): string {
  const params = new URLSearchParams();
  if (deviceId) params.set('device_id', deviceId);
  if (timeZone) params.set('tz', timeZone);
  params.set('lang', lang);
  return `/?${params.toString()}`;
}
