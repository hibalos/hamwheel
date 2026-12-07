import { readdirSync, readFileSync } from 'node:fs';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';
import type { AlertItem, DailySummaryRecord, DashboardData, HealthDeviceStatus } from '../core/types.js';
import { getUiStrings, renderDashboardHtml, renderLoginHtml } from '../lib/dashboard.js';
import {
  Alert,
  Badge,
  BarTrendChart,
  BarTrendLegend,
  Button,
  Card,
  HourlyHeatmap,
  MetricCard,
  PasswordField,
  SegmentedChoice,
  SegmentedNav,
  SelectField,
  Separator,
  renderDocumentHtml,
} from '../ui/primitives/index.js';

const html = (node: ReactElement): string => renderToStaticMarkup(node);

function attr(markup: string, selector: RegExp, name: string): string | undefined {
  const tag = markup.match(selector)?.[0];
  return tag?.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
}

function classesOf(markup: string, selector: RegExp): string[] {
  return (attr(markup, selector, 'class') ?? '').split(/\s+/);
}

describe('generic UI primitives', () => {
  it('merges className overrides with cn instead of appending conflicting utilities', () => {
    const button = html(<Button className="h-12 bg-red-500">Go</Button>);
    const buttonClasses = classesOf(button, /<button[^>]*>/);
    expect(buttonClasses).toContain('h-12');
    expect(buttonClasses).toContain('bg-red-500');
    expect(buttonClasses).not.toContain('h-10');
    expect(buttonClasses).not.toContain('bg-primary');
    expect(attr(button, /<button[^>]*>/, 'data-slot')).toBe('button');
    expect(attr(button, /<button[^>]*>/, 'type')).toBe('button');

    const card = html(<Card className="p-0">x</Card>);
    const cardClasses = classesOf(card, /<section[^>]*>/);
    expect(cardClasses).toContain('p-0');
    expect(cardClasses).not.toContain('p-4');

    const badge = html(<Badge tone="danger" dot className="px-4">Offline</Badge>);
    expect(classesOf(badge, /<span[^>]*>/)).toEqual(expect.arrayContaining(['px-4', 'bg-danger-bg']));
    expect(classesOf(badge, /<span[^>]*>/)).not.toContain('px-2.5');
    expect(badge).toContain('aria-hidden="true"');
  });

  it('links PasswordField label, input, toggle and error through ui-sdk generated ids', () => {
    const markup = html(<PasswordField name="token" label="Token" errorMessage="Wrong token" toggleLabel="Show" />);
    const controlId = attr(markup, /<input[^>]*>/, 'id');
    expect(controlId).toBeTruthy();
    expect(attr(markup, /<label[^>]*>/, 'for')).toBe(controlId);
    expect(attr(markup, /<button[^>]*>/, 'aria-controls')).toBe(controlId);
    expect(attr(markup, /<input[^>]*>/, 'type')).toBe('password');
    expect(attr(markup, /<input[^>]*>/, 'name')).toBe('token');
    expect(attr(markup, /<input[^>]*>/, 'aria-invalid')).toBe('true');
    const errorId = attr(markup, /<div[^>]*role="alert"[^>]*>/, 'id');
    expect(errorId).toBeTruthy();
    expect(attr(markup, /<input[^>]*>/, 'aria-describedby')?.split(' ')).toContain(errorId);
    expect(markup).toMatch(/role="alert"[^>]*>Wrong token</);

    const clean = html(<PasswordField name="token" label="Token" />);
    expect(clean).not.toContain('aria-invalid');
    expect(clean).not.toContain('role="alert"');
  });

  it('renders SegmentedChoice as an accessible radio group that submits the checked value', () => {
    const markup = html(
      <SegmentedChoice
        ariaLabel="Range"
        name="range"
        defaultValue="7d"
        options={[
          { value: '24h', label: '24h' },
          { value: '7d', label: '7 days' },
        ]}
        className="h-10"
      />,
    );
    expect(markup).toMatch(/role="radiogroup"/);
    expect(attr(markup, /<div[^>]*role="radiogroup"[^>]*>/, 'aria-label')).toBe('Range');
    expect(classesOf(markup, /<div[^>]*role="radiogroup"[^>]*>/)).toContain('h-10');
    expect(classesOf(markup, /<div[^>]*role="radiogroup"[^>]*>/)).not.toContain('h-8');
    expect(markup).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>7 days</);
    expect(markup).toMatch(/role="radio"[^>]*aria-checked="false"[^>]*>24h</);
    expect(markup).toMatch(/<input[^>]*name="range"[^>]*checked=""[^>]*value="7d"/);
  });

  it('marks the active SegmentedNav link and normalises hreflang in the document shell', () => {
    const nav = (
      <SegmentedNav
        ariaLabel="Language"
        items={[
          { key: 'en', label: 'EN', href: '/?lang=en', active: false, lang: 'en', hrefLang: 'en' },
          { key: 'ja', label: '日本語', href: '/?lang=ja', active: true, lang: 'ja', hrefLang: 'ja' },
        ]}
      />
    );
    const doc = renderDocumentHtml(nav, { lang: 'en', title: 'T', css: '' });
    expect(doc).toContain('<nav aria-label="Language"');
    expect(doc).toMatch(/<a href="\/\?lang=ja" lang="ja" hreflang="ja" aria-current="page"/);
    expect(doc).toMatch(/<a href="\/\?lang=en" lang="en" hreflang="en" class=/);
    expect(doc).not.toContain('hrefLang');
  });

  it('renders MetricCard meter via ui-sdk with clamping, label wiring and warning tone emphasis', () => {
    const markup = html(
      <MetricCard label="Baseline" value="250%" meter={{ value: 250, max: 200 }} tone="warning" className="rounded-none" />,
    );
    expect(attr(markup, /<div[^>]*role="meter"[^>]*>/, 'aria-valuenow')).toBe('200');
    expect(attr(markup, /<div[^>]*role="meter"[^>]*>/, 'aria-valuemax')).toBe('200');
    const labelId = attr(markup, /<div[^>]*role="meter"[^>]*>/, 'aria-labelledby');
    expect(markup).toContain(`id="${labelId}"`);
    const cardClasses = classesOf(markup, /<div[^>]*data-tone="warning"[^>]*>/);
    expect(cardClasses).toEqual(expect.arrayContaining(['border-2', 'border-warning-border', 'rounded-none']));
    expect(cardClasses).not.toContain('rounded-xl');

    const plain = html(<MetricCard label="Distance" value="1 m" />);
    expect(plain).not.toContain('role="meter"');
    expect(plain).toContain('data-tone="default"');
  });

  it('renders BarTrendChart bars, highlighted anomalies, reference line, halo labels and legend', () => {
    const markup = html(
      <BarTrendChart
        ariaLabel="Trend"
        emptyMessage="none"
        referenceValue={150}
        unitSuffix="m"
        items={[
          { key: 'a', label: '12-01', value: 100, tooltip: 'a: 100' },
          { key: 'b', label: '12-02', value: 230.4, tooltip: 'b: 230', highlighted: true },
        ]}
      />,
    );
    expect(markup).toMatch(/<svg[^>]*role="img"[^>]*aria-label="Trend"/);
    expect(markup.match(/<rect /g)).toHaveLength(2);
    expect(markup.match(/fill="var\(--ui-chart-bar-highlight\)"/g)).toHaveLength(1);
    expect(markup).toMatch(/<rect[^>]*fill="var\(--ui-chart-bar-highlight\)" data-highlighted="true"><title>b: 230<\/title>/);
    expect(markup).toContain('data-reference-line="true"');
    expect(markup).toContain('stroke="var(--ui-chart-label-halo)"');
    expect(markup).toContain('paint-order="stroke"');
    expect(markup).toContain('>300m<');
    expect(markup).toContain('>230<');
    // The reference line is drawn before the first bar so it never covers bars or value labels.
    expect(markup.indexOf('data-reference-line')).toBeLessThan(markup.indexOf('<rect'));

    const empty = html(<BarTrendChart ariaLabel="Trend" emptyMessage="No data yet" items={[]} />);
    expect(empty).toMatch(/^<p [^>]*>No data yet<\/p>$/);

    expect(html(<BarTrendLegend label="median: 150 m" />)).toMatch(/^<span class="median-legend"><span aria-hidden="true"[^>]*><\/span>median: 150 m<\/span>$/);
  });

  it('renders HourlyHeatmap as 24 cells starting at an arbitrary hour with intensity levels', () => {
    const values = Array.from({ length: 24 }, (_, i) => (i === 2 ? 100 : i === 3 ? 10 : 0));
    const markup = html(
      <HourlyHeatmap values={values} startHour={22} ariaLabel="Heatmap" formatTick={(hh) => `${hh}h`} />,
    );
    const hours = [...markup.matchAll(/data-hour="(\d\d)"/g)].map((m) => m[1]);
    expect(hours).toHaveLength(24);
    expect(hours.slice(0, 3)).toEqual(['22', '23', '00']);
    expect(hours[23]).toBe('21');
    expect(markup).toMatch(/data-hour="00" data-level="4"/);
    expect(markup).toMatch(/data-hour="01" data-level="1"/);
    expect(markup).toMatch(/data-hour="22" data-level="0"/);
    expect(markup).toContain('fill="var(--ui-heat-4)"');
    expect(markup).toContain('>22h<');
    expect(markup).toContain('>21h<');
    // Missing values are rendered as empty cells rather than dropped.
    expect(html(<HourlyHeatmap values={[]} ariaLabel="Heatmap" />).match(/data-level="0"/g)).toHaveLength(24);
  });

  it('renders Alert, Separator and SelectField with their accessibility and no-JS contracts', () => {
    expect(html(<Alert>Heads up</Alert>)).toMatch(/^<div role="alert" data-tone="warning"/);
    expect(html(<Separator orientation="vertical" />)).toMatch(/role="none"[^>]*data-orientation="vertical"/);
    expect(html(<Separator decorative={false} />)).toMatch(/role="separator"/);

    const doc = renderDocumentHtml(
      <SelectField
        name="tz"
        value="Asia/Tokyo"
        ariaLabel="Timezone"
        submitLabel="Apply"
        hiddenFields={[{ name: 'lang', value: 'ja' }]}
        options={[
          { value: 'UTC', label: 'UTC' },
          { value: 'Asia/Tokyo', label: 'Asia/Tokyo' },
        ]}
      />,
      { lang: 'en', title: 'T', css: '' },
    );
    expect(doc).toMatch(/<form [^>]*action="\/" method="GET">/);
    expect(doc).toContain('<input type="hidden" name="lang" value="ja"/>');
    expect(doc).toMatch(/<select name="tz" aria-label="Timezone" data-auto-submit="true"/);
    expect(doc).toContain('<option value="Asia/Tokyo" selected>Asia/Tokyo</option>');
    expect(doc).toContain('<option value="UTC">UTC</option>');
    expect(doc).toContain('<noscript><button type="submit"');
  });

  it('escapes document title and lang and never interpolates them into inline scripts', () => {
    const doc = renderDocumentHtml(<p>hrefLang=&quot;x&quot; selected=&quot;&quot;</p>, {
      lang: 'en"><script>alert(1)</script>',
      title: '</title><script>alert(2)</script>',
      css: '',
    });
    expect(doc).toContain('<html lang="en&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">');
    expect(doc).toContain('<title>&lt;/title&gt;&lt;script&gt;alert(2)&lt;/script&gt;</title>');
    expect(doc).not.toContain('alert(1)</script>');
    expect(doc).not.toContain('alert(2)</script>');
    expect(doc.match(/<script>/g)).toHaveLength(2);
    // Text content that merely looks like attributes is left untouched.
    expect(doc).toContain('<p>hrefLang=&quot;x&quot; selected=&quot;&quot;</p>');
  });

  it('keeps the primitives layer free of Hamwheel domain imports and names', () => {
    const dir = new URL('../ui/primitives/', import.meta.url);
    const files = readdirSync(dir).filter((f) => /\.(tsx?|css)$/.test(f));
    expect(files).toContain('index.ts');
    for (const file of files) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      expect(source, file).not.toMatch(/from ['"][^'"]*\/(core|db|repositories|hamwheel)\//);
      expect(source, file).not.toMatch(/hamwheel|hamster/i);
    }
  });
});

const device: HealthDeviceStatus = {
  device_id: 'wheel-01',
  label: 'Mochi',
  fw_version: '0.2.0',
  last_seq: 42,
  last_recv_ts: 1765110000,
  offline: false,
  minutes_since_last_seen: 3,
  track_diameter_mm: 195,
  timezone: 'Asia/Tokyo',
  day_cutoff_hour: 12,
};

function record(day: string, distanceM: number, alerts: AlertItem[] = []): DailySummaryRecord {
  return {
    deviceId: 'wheel-01',
    day,
    totalRev: 1000,
    distanceM,
    activeMinutes: 60,
    sessionCount: 3,
    maxSpeedMps: 1.2,
    binCount: 1440,
    vsPrevDayPct: 100,
    vsMedian7dPct: 100,
    hourlyDistanceM: new Array<number>(24).fill(10),
    alerts,
    summaryText: null,
    computedAt: 0,
  };
}

const ALERTS: AlertItem[] = [
  {
    code: 'low_activity',
    severity: 'warning',
    message: 'Activity (300 m) is 15% of the 7-day median (2000 m).',
    details: { distance_m: 300, ratio_pct: 15, median_7d_m: 2000 },
  },
  {
    code: 'high_spike',
    severity: 'warning',
    message: 'Activity (9000 m) is 450% of the 7-day median (2000 m); check for sensor chatter.',
    details: { distance_m: 9000, ratio_pct: 450, median_7d_m: 2000 },
  },
  {
    code: 'offline',
    severity: 'warning',
    message: 'No telemetry received for 90 minutes.',
    details: { minutes_since_last_seen: 90 },
  },
];

function dashboard(overrides: Partial<DashboardData> = {}): DashboardData {
  return {
    devices: [device],
    selectedDevice: device,
    latestSummary: {
      device_id: 'wheel-01',
      day: '2026-12-07',
      timezone: 'Asia/Tokyo',
      window_start: '2026-12-07T03:00:00Z',
      window_end: '2026-12-08T03:00:00Z',
      metrics: {
        total_rev: 4200,
        distance_m: 300,
        active_minutes: 95,
        session_count: 5,
        max_speed_mps: 1.75,
        max_speed_kmh: 6.3,
        vs_prev_day_pct: 14.2,
        vs_median_7d_pct: 15,
      },
      hourly_distance_m: new Array<number>(24).fill(12.5),
      alerts: ALERTS,
      summary_text: null,
      disclaimer: 'For observation only; not a veterinary diagnosis.',
    },
    recentSummaries: [record('2026-12-05', 2000), record('2026-12-06', 2100), record('2026-12-07', 300, ALERTS)],
    median7dM: 2000,
    disclaimer: 'For observation only; not a veterinary diagnosis.',
    ...overrides,
  };
}

describe('Hamwheel views', () => {
  it('inlines compiled Tailwind v4 + ui-sdk layer CSS with light and dark theme tokens', () => {
    const doc = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false });
    const css = doc.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
    expect(css).toContain('@layer ui-sdk');
    expect(css).not.toMatch(/@import\s+["']tailwindcss["']/);
    expect(css).not.toContain('@theme');
    // Utilities used by the views are compiled, including responsive variants and custom tokens.
    expect(css).toContain('.grid-cols-2');
    expect(css).toMatch(/\.sm\\:grid-cols-4/);
    expect(css).toContain('.bg-canvas');
    expect(css).toContain('.border-warning-border');
    expect(css).toMatch(/--color-canvas:\s*var\(--ui-canvas\)/);
    // Light defaults, automatic dark mode, and manual overrides.
    expect(css).toMatch(/--ui-canvas:\s*#f8fafc/);
    expect(css).toMatch(/prefers-color-scheme:\s*dark/);
    expect(css).toMatch(/:root:not\(\[data-theme=["']?light["']?\]\)/);
    expect(css).toMatch(/:root\[data-theme=["']?dark["']?\]/);
    expect(css).toMatch(/--ui-canvas:\s*#0b1120/);
    expect(css).toContain('.median-legend');
    // Sources are limited to app/ui, so utilities that only appear in tests are not compiled.
    expect(css).not.toContain('.bg-red-500');
  });

  it('translates low_activity, high_spike and offline alerts into Japanese and highlights anomalies', () => {
    const doc = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false, lang: 'ja' });
    const alert = doc.match(/<div role="alert"[\s\S]*?<\/div><\/div>/)?.[0] ?? '';
    expect(alert).toContain('活動アラート (3件)');
    expect(alert).toContain('走行距離 (300 m) が前7日中央値 (2000 m) の 15% に低下しています。');
    expect(alert).toContain('走行距離 (9000 m) が前7日中央値 (2000 m) の 450% です（センサー誤検知の可能性を確認してください）。');
    expect(alert).toContain('90 分間データを受信していません。電源や Wi-Fi を確認してください。');
    expect(alert).not.toContain('Activity (');
    expect(alert).not.toContain('No telemetry received');
    // Baseline KPI card is emphasised and the anomalous day's bar is highlighted.
    expect(doc).toMatch(/<div data-tone="warning"[^>]*border-warning-border[^>]*><div id="[^"]+"[^>]*>7日中央値比</);
    expect(doc.match(/data-highlighted="true"/g)).toHaveLength(1);

    const en = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false, lang: 'en' });
    expect(en).toContain('Activity (300 m) is 15% of the 7-day median (2000 m).');
  });

  it('renders the single-column dashboard with header controls, KPI grid, health strip and disclaimer', () => {
    const second: HealthDeviceStatus = { ...device, device_id: 'wheel-02', label: 'Kinako' };
    const doc = renderDashboardHtml(dashboard({ devices: [device, second] }), {
      viewerAuthEnabled: true,
      lang: 'en',
      timezone: 'Asia/Tokyo',
    });
    expect(doc).toContain('<html lang="en">');
    expect(doc).toContain('<title>Hamwheel · Exercise Wheel Telemetry</title>');
    expect(doc).toContain('class="mx-auto max-w-3xl');
    expect(doc).toContain('class="grid grid-cols-2 gap-3 sm:grid-cols-4"');
    expect(doc).toMatch(/data-tone="success"[^>]*>.*?Online<\/span>/);
    expect(doc).toContain('Hamster exercise wheel telemetry');
    expect(doc).toContain('<select name="device_id" aria-label="Select device" data-auto-submit="true"');
    expect(doc).toContain('<option value="wheel-01" selected>Mochi</option>');
    expect(doc).toContain('data-theme-toggle="true"');
    expect(doc).toContain('<input type="hidden" name="action" value="logout"/>');
    expect(doc).toContain('Sign Out');
    expect(doc).toContain('class="median-legend"');
    expect(doc).toContain('7d median: 2000 m');
    expect(doc).toContain('24-Hour Activity Heatmap (starting at 12:00)');
    const strip = doc.match(/<ul[\s\S]*?<\/ul>/)?.[0] ?? '';
    expect(strip).toContain('<li>FW: 0.2.0</li>');
    expect(strip).toContain('Cutoff: 12:00 Asia/Tokyo');
    expect(strip).not.toMatch(/>\s*\|\s*</);
    expect(strip).not.toContain('role="separator"');
    expect(doc).toContain('For observation only; not a veterinary diagnosis.');
    expect(doc).not.toContain('小動物');

    const single = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false });
    expect(single).not.toContain('name="device_id" aria-label');
    expect(single).not.toContain('value="logout"');
  });

  it('renders the empty state without raw HTML injection from the dictionary', () => {
    const doc = renderDashboardHtml(
      dashboard({ latestSummary: null, recentSummaries: [], median7dM: null, devices: [], selectedDevice: null }),
      { viewerAuthEnabled: false, lang: 'ja' },
    );
    expect(doc).toContain('まだデータがありません');
    expect(doc).toMatch(/<code[^>]*>POST \/api\/v1\/bins<\/code> へ 1 分ビンを送信するか/);
    expect(doc).toContain('日次サマリーがまだありません');
    expect(doc).not.toContain('class="median-legend"');
    expect(doc).not.toContain('role="alert"');
    expect(doc).toContain('獣医学的な診断ではありません');
  });

  it('renders the login page with linked token field and accessible error', () => {
    const failed = renderLoginHtml('トークンが正しくありません。もう一度お試しください。', 'ja');
    expect(failed).toContain('<html lang="ja">');
    expect(failed).toContain('<title>Hamwheel · ログイン</title>');
    expect(failed).toMatch(/<form [^>]*action="\/" method="POST">/);
    expect(failed).toContain('<input type="hidden" name="action" value="login"/>');
    expect(failed).toContain('<input type="hidden" name="lang" value="ja"/>');
    const controlId = attr(failed, /<input[^>]*name="token"[^>]*>/, 'id');
    expect(attr(failed, /<label[^>]*>/, 'for')).toBe(controlId);
    expect(failed).toMatch(/<label[^>]*>閲覧トークン<\/label>/);
    expect(attr(failed, /<input[^>]*name="token"[^>]*>/, 'aria-invalid')).toBe('true');
    expect(failed).toMatch(/role="alert"[^>]*>トークンが正しくありません。もう一度お試しください。</);
    expect(failed).toContain('aria-label="トークンを表示"');
    expect(failed).toMatch(/<a href="\/\?lang=ja" lang="ja" hreflang="ja" aria-current="page"/);
    expect(failed).toContain('data-theme-toggle="true"');
    expect(failed).toContain('獣医学的な診断ではありません');

    const fresh = renderLoginHtml(undefined, 'en');
    expect(fresh).toContain('<title>Hamwheel · Sign In</title>');
    expect(fresh).not.toContain('aria-invalid');
    expect(fresh).not.toContain('role="alert"');
    expect(fresh).toContain('For observation only; not a veterinary diagnosis.');
  });
});

interface Mounted {
  dom: JSDOM;
  doc: Document;
  errors: string[];
  submits: HTMLFormElement[];
}

/** Loads a rendered document in jsdom with its inline scripts running, as a browser would. */
function mount(markup: string, { scripts = true }: { scripts?: boolean } = {}): Mounted {
  const errors: string[] = [];
  const submits: HTMLFormElement[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => {
    // jsdom cannot parse some modern CSS in the inlined Tailwind bundle; only script errors matter here.
    if (!/Could not parse CSS stylesheet/.test(err.message)) errors.push(err.message);
  });
  const dom = new JSDOM(markup, {
    url: 'http://localhost/',
    runScripts: scripts ? 'dangerously' : undefined,
    virtualConsole,
    beforeParse(window) {
      window.matchMedia = ((query: string) => ({ matches: false, media: query })) as unknown as typeof window.matchMedia;
      window.HTMLFormElement.prototype.submit = function submit(this: HTMLFormElement) {
        submits.push(this);
      };
    },
  });
  return { dom, doc: dom.window.document, errors, submits };
}

function fire(m: Mounted, target: EventTarget, type: string, init: Record<string, unknown> = {}): Event {
  const { window } = m.dom;
  const event =
    type === 'keydown'
      ? new window.KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
      : type === 'click' || type === 'mousedown'
        ? new window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
        : new window.Event(type, { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

describe('review fixes', () => {
  it('keeps the legacy getUiStrings().noTelemetryBody property alongside the React split keys', () => {
    expect(getUiStrings('en').noTelemetryBody).toBe(
      'Post 1-minute bins to <code>POST /api/v1/bins</code> or run the Python simulator to see daily metrics here.',
    );
    expect(getUiStrings('ja').noTelemetryBody).toBe(
      '<code>POST /api/v1/bins</code> へ 1 分ビンを送信するか、Python シミュレーターを実行すると日次データが表示されます。',
    );
    for (const lang of ['en', 'ja'] as const) {
      const t = getUiStrings(lang);
      expect(t.noTelemetryBody).toBe(`${t.noTelemetryBefore}<code>POST /api/v1/bins</code>${t.noTelemetryAfter}`);
    }
  });

  it('announces the actual median ratio as the meter aria-valuetext', () => {
    const at = (pct: number): string | undefined => {
      const data = dashboard({ latestSummary: { ...dashboard().latestSummary!, alerts: [], metrics: { ...dashboard().latestSummary!.metrics, vs_median_7d_pct: pct } } });
      return attr(renderDashboardHtml(data, { viewerAuthEnabled: false }), /<div[^>]*role="meter"[^>]*>/, 'aria-valuetext');
    };
    expect(at(100)).toBe('100.0%');
    expect(at(140)).toBe('140.0%');
    expect(at(250)).toBe('250.0%');
    const meter = html(<MetricCard label="L" value="v" meter={{ value: 100, max: 200, valueText: '100.0%' }} />);
    expect(attr(meter, /<div[^>]*role="meter"[^>]*>/, 'aria-valuetext')).toBe('100.0%');
    expect(attr(meter, /<div[^>]*role="meter"[^>]*>/, 'aria-valuenow')).toBe('100');
    // Without valueText the library default (fill percentage) is kept.
    expect(attr(html(<MetricCard label="L" value="v" meter={{ value: 50, max: 200 }} />), /<div[^>]*role="meter"[^>]*>/, 'aria-valuetext')).toBe('25%');
  });

  it('lets SegmentedChoice change selection by click, arrow keys, and form reset in static HTML forms', async () => {
    const m = mount(
      renderDocumentHtml(
        <form id="f">
          <SegmentedChoice
            ariaLabel="Range"
            name="range"
            defaultValue="7d"
            options={[
              { value: '24h', label: '24h' },
              { value: '7d', label: '7d' },
              { value: '30d', label: '30d' },
            ]}
          />
        </form>,
        { lang: 'en', title: 'T', css: '' },
      ),
    );
    const form = m.doc.getElementById('f') as HTMLFormElement;
    const items = [...m.doc.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const state = (): string[] => items.map((b) => `${b.getAttribute('aria-checked')}/${b.hasAttribute('data-checked') ? 'c' : 'u'}/${b.getAttribute('tabindex')}`);
    const value = (): FormDataEntryValue | null => new m.dom.window.FormData(form).get('range');
    expect(value()).toBe('7d');

    fire(m, items[0], 'click');
    expect(state()).toEqual(['true/c/0', 'false/u/-1', 'false/u/-1']);
    expect(value()).toBe('24h');

    items[0].focus();
    expect(fire(m, items[0], 'keydown', { key: 'ArrowLeft' }).defaultPrevented).toBe(true);
    expect(value()).toBe('30d');
    expect(m.doc.activeElement).toBe(items[2]);
    fire(m, items[2], 'keydown', { key: 'ArrowRight' });
    expect(value()).toBe('24h');
    fire(m, items[0], 'keydown', { key: 'ArrowDown' });
    expect(state()).toEqual(['false/u/-1', 'true/c/0', 'false/u/-1']);
    expect(value()).toBe('7d');
    fire(m, items[2], 'click');
    expect(value()).toBe('30d');
    form.reset();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(value()).toBe('7d');
    expect(state()).toEqual(['false/u/-1', 'true/c/0', 'false/u/-1']);
    expect(fire(m, items[1], 'keydown', { key: 'a' }).defaultPrevented).toBe(false);
    expect(m.errors).toEqual([]);
  });

  it('keeps focus in the token input when toggling visibility and re-masks it on submit', () => {
    const m = mount(renderLoginHtml(undefined, 'en'));
    const input = m.doc.querySelector<HTMLInputElement>('input[name="token"]')!;
    const toggle = m.doc.querySelector<HTMLButtonElement>('[data-password-toggle="true"]')!;
    expect(toggle.getAttribute('aria-controls')).toBe(input.id);

    expect(fire(m, toggle, 'pointerdown').defaultPrevented).toBe(true);
    expect(fire(m, toggle, 'mousedown').defaultPrevented).toBe(true);
    input.focus();
    input.value = 'abcdef';
    input.setSelectionRange(3, 6, 'backward');
    fire(m, toggle, 'click');
    expect(input.type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(m.doc.activeElement).toBe(input);
    expect(input.selectionStart).toBe(3);
    expect(input.selectionEnd).toBe(6);
    expect(input.selectionDirection).toBe('backward');

    fire(m, input.form!, 'submit');
    expect(input.type).toBe('password');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(new m.dom.window.FormData(input.form!).get('token')).toBe('abcdef');
    expect(m.errors).toEqual([]);
  });

  it('lets 64-character device ids wrap inside the device health strip and header', () => {
    const longId = 'z'.repeat(64);
    const longDevice: HealthDeviceStatus = { ...device, device_id: longId, label: '' };
    const doc = renderDashboardHtml(dashboard({ devices: [longDevice, device], selectedDevice: longDevice }), {
      viewerAuthEnabled: false,
    });
    const ul = doc.match(/<ul [^>]*>/)?.[0] ?? '';
    expect(ul).toMatch(/class="[^"]*\bwrap-anywhere\b/);
    expect(ul).toMatch(/class="[^"]*\bmin-w-0\b/);
    expect(doc).toContain(`<li class="min-w-0"><strong class="font-semibold text-ink">${longId}</strong> (${longId})</li>`);
    expect(doc).toMatch(/<select name="device_id"[^>]*class="[^"]*\bmax-w-48\b[^"]*\btruncate\b/);
    const css = doc.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
    expect(css).toMatch(/\.wrap-anywhere\s*\{\s*overflow-wrap:\s*anywhere/);
    expect(css).toMatch(/\.min-w-0\s*\{\s*min-width:\s*(0|calc)/);
  });

  it('auto-submits through the form prototype even when a control is named "submit"', () => {
    const m = mount(
      renderDocumentHtml(
        <SelectField
          name="submit"
          value="a"
          ariaLabel="Pick"
          submitLabel="Apply"
          options={[
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ]}
        />,
        { lang: 'en', title: 'T', css: '' },
      ),
    );
    const select = m.doc.querySelector('select')!;
    // Browsers expose a control named "submit" as form.submit (jsdom does not, so reproduce it):
    // calling el.form.submit() would then throw "form.submit is not a function".
    Object.defineProperty(select.form!, 'submit', { value: select, configurable: true });
    expect(typeof select.form!.submit).not.toBe('function');
    select.value = 'b';
    fire(m, select, 'change');
    expect(m.submits).toEqual([select.form]);
    expect(m.errors).toEqual([]);
  });

  it('hides script-only buttons unless the inline script marked the document as JS-enabled', () => {
    const login = renderLoginHtml(undefined, 'en');
    expect(login).toMatch(/<button[^>]*data-password-toggle="true" data-js-only="true"/);
    expect(login).toMatch(/<button[^>]*data-theme-toggle="true" data-js-only="true"/);
    const dash = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false });
    expect(dash).toMatch(/<button[^>]*data-theme-toggle="true" data-js-only="true"/);
    const css = login.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
    expect(css).toMatch(/html:not\(\[data-js=["']?true["']?\]\) \[data-js-only=["']?true["']?\]\s*\{\s*display:\s*none\s*!important/);
    // The rule is unlayered so no utility (e.g. `inline-flex`) can override it.
    const ruleIndex = css.search(/html:not\(\[data-js/);
    const before = css.slice(0, ruleIndex);
    expect((before.match(/\{/g) ?? []).length - (before.match(/\}/g) ?? []).length).toBe(0);

    expect(mount(login).doc.documentElement.getAttribute('data-js')).toBe('true');
    expect(mount(login, { scripts: false }).doc.documentElement.hasAttribute('data-js')).toBe(false);
  });

  it('labels highlighted anomaly bars in their tooltip, not by colour alone', () => {
    const ja = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false, lang: 'ja' });
    const titles = [...ja.matchAll(/<rect[^>]*fill="var\(--ui-chart-bar[^"]*\)"[^>]*><title>([^<]*)<\/title>/g)].map((t) => t[1]);
    expect(titles).toEqual([
      '2026-12-05: 2000.0 m (60 分)',
      '2026-12-06: 2100.0 m (60 分)',
      '2026-12-07: 300.0 m (60 分) · 活動アラートあり',
    ]);
    const en = renderDashboardHtml(dashboard(), { viewerAuthEnabled: false, lang: 'en' });
    expect(en).toContain('<title>2026-12-07: 300.0 m (60 min) · Activity alert</title>');
    expect(en.match(/Activity alert<\/title>/g)).toHaveLength(1);
  });
});
