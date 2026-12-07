import type * as React from 'react';
import type { DashboardData } from '../../core/types.js';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  BarTrendChart,
  BarTrendLegend,
  Button,
  Card,
  CardBody,
  CardHeader,
  CardTitle,
  HourlyHeatmap,
  MetricCard,
  SelectField,
  ThemeToggle,
} from '../primitives/index.js';
import { COMMON_TIMEZONES, formatLastSeen, formatPct, getUiStrings, type DashboardLang } from './i18n.js';
import { LangSwitch } from './lang-switch.js';

/** Alert codes that describe the latest day's distance relative to the 7-day median. */
const BASELINE_ALERT_CODES: ReadonlySet<string> = new Set(['low_activity', 'high_spike']);

export interface DashboardPageProps {
  data: DashboardData;
  viewerAuthEnabled: boolean;
  lang: DashboardLang;
  timezone?: string;
}

export function DashboardPage({ data, viewerAuthEnabled, lang, timezone }: DashboardPageProps): React.JSX.Element {
  const t = getUiStrings(lang);
  const device = data.selectedDevice;
  const summary = data.latestSummary;
  const alerts = summary?.alerts ?? [];
  const cutoffHour = device?.day_cutoff_hour ?? 0;
  const selectedTz = timezone ?? device?.timezone ?? summary?.timezone ?? 'UTC';
  const timezoneOptions = (COMMON_TIMEZONES.includes(selectedTz) ? COMMON_TIMEZONES : [selectedTz, ...COMMON_TIMEZONES]).map(
    (tz) => ({ value: tz, label: tz }),
  );
  const baselineAnomaly = alerts.some((a) => BASELINE_ALERT_CODES.has(a.code));

  return (
    <main className="mx-auto max-w-3xl px-4 pt-6 pb-12 sm:px-6">
      <header className="mb-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h1 className="m-0 text-2xl font-bold tracking-tight text-ink">Hamwheel</h1>
              {device && (
                <Badge tone={device.offline ? 'danger' : 'success'} dot>
                  {device.offline ? t.offline : t.online}
                </Badge>
              )}
            </div>
            <p className="mt-0.5 mb-0 text-sm text-ink-muted">{t.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <LangSwitch lang={lang} t={t} deviceId={device?.device_id} timeZone={selectedTz} />
            <SelectField
              name="tz"
              value={selectedTz}
              options={timezoneOptions}
              ariaLabel={t.selectTimezoneAria}
              submitLabel={t.applyButton}
              hiddenFields={[
                { name: 'lang', value: lang },
                ...(device ? [{ name: 'device_id', value: device.device_id }] : []),
              ]}
            />
            {data.devices.length > 1 && (
              <SelectField
                name="device_id"
                value={device?.device_id ?? ''}
                options={data.devices.map((d) => ({ value: d.device_id, label: d.label || d.device_id }))}
                ariaLabel={t.selectDeviceAria}
                submitLabel={t.applyButton}
                hiddenFields={[
                  { name: 'lang', value: lang },
                  { name: 'tz', value: selectedTz },
                ]}
              />
            )}
            <ThemeToggle ariaLabel={t.themeToggleAria} />
            {viewerAuthEnabled && (
              <form method="POST" action="/" className="m-0">
                <input type="hidden" name="action" value="logout" />
                <input type="hidden" name="lang" value={lang} />
                <input type="hidden" name="tz" value={selectedTz} />
                <Button type="submit" variant="secondary" size="sm">
                  {t.signOut}
                </Button>
              </form>
            )}
          </div>
        </div>
      </header>

      <div className="flex flex-col gap-4">
        {alerts.length > 0 && (
          <Alert tone="warning">
            <AlertTitle>{t.activityAlerts(alerts.length)}</AlertTitle>
            <AlertDescription>
              {alerts.map((alert, idx) => (
                <p key={`${alert.code}-${idx}`} className="m-0">
                  <code className="rounded bg-surface px-1.5 py-0.5 font-mono text-xs font-semibold">{alert.code}</code>
                  {`: ${t.formatAlertMessage(alert)}`}
                </p>
              ))}
            </AlertDescription>
          </Alert>
        )}

        {summary ? (
          <Card>
            <CardHeader>
              <CardTitle>{t.latestDayHeading(summary.day, summary.timezone)}</CardTitle>
            </CardHeader>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricCard
                label={t.distanceLabel}
                value={`${summary.metrics.distance_m.toFixed(1)} m`}
                subtext={`${(summary.metrics.distance_m / 1000).toFixed(2)} km · ${summary.metrics.total_rev.toLocaleString('en-US')} ${t.revUnit}`}
                tone="accent"
              />
              <MetricCard
                label={t.activeTimeLabel}
                value={`${summary.metrics.active_minutes} ${t.minUnit}`}
                subtext={t.sessionsUnit(summary.metrics.session_count)}
              />
              <MetricCard
                label={t.maxSpeedLabel}
                value={summary.metrics.max_speed_mps !== null ? `${summary.metrics.max_speed_mps.toFixed(2)} m/s` : '—'}
                subtext={
                  summary.metrics.max_speed_kmh !== null ? `${summary.metrics.max_speed_kmh.toFixed(2)} km/h` : t.noValidSpeed
                }
              />
              <MetricCard
                label={t.baselineLabel}
                value={formatPct(summary.metrics.vs_median_7d_pct)}
                subtext={t.baselineSub(formatPct(summary.metrics.vs_prev_day_pct))}
                meter={
                  summary.metrics.vs_median_7d_pct !== null
                    ? {
                        value: summary.metrics.vs_median_7d_pct,
                        max: 200,
                        valueText: formatPct(summary.metrics.vs_median_7d_pct),
                      }
                    : null
                }
                tone={baselineAnomaly ? 'warning' : 'default'}
              />
            </div>
            {summary.summary_text && (
              <p className="mt-3.5 mb-0 border-l-3 border-accent pl-3 text-sm text-ink-secondary">{summary.summary_text}</p>
            )}
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{t.noTelemetryHeading}</CardTitle>
            </CardHeader>
            <CardBody>
              <p className="m-0 text-ink-muted">
                {t.noTelemetryBefore}
                <code className="rounded bg-surface-subtle px-1.5 py-0.5 font-mono text-xs text-ink">POST /api/v1/bins</code>
                {t.noTelemetryAfter}
              </p>
            </CardBody>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>{t.sevenDayHeading}</CardTitle>
            {data.median7dM !== null && <BarTrendLegend label={t.medianLabel(Math.round(data.median7dM))} />}
          </CardHeader>
          <BarTrendChart
            items={data.recentSummaries.map((s) => ({
              key: s.day,
              label: s.day.slice(5),
              value: s.distanceM,
              highlighted: s.alerts.length > 0,
              tooltip: `${s.day}: ${s.distanceM.toFixed(1)} m (${s.activeMinutes} ${t.minUnit})`,
            }))}
            ariaLabel={t.sevenDayAria}
            emptyMessage={t.sevenDayEmpty}
            highlightLabel={t.alertBarLabel}
            referenceValue={data.median7dM}
            unitSuffix="m"
          />
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t.heatmapHeading(cutoffHour)}</CardTitle>
          </CardHeader>
          <HourlyHeatmap
            values={summary?.hourly_distance_m ?? []}
            startHour={cutoffHour}
            ariaLabel={t.heatmapAria}
            formatTick={t.hourTick}
            formatTooltip={(hh, value) => `${hh}:00 — ${value.toFixed(1)} m`}
          />
        </Card>

        {device && (
          <Card>
            <CardHeader>
              <CardTitle>{t.deviceHealthHeading}</CardTitle>
            </CardHeader>
            {/*
              Plain gap-separated items: no separator glyphs, so nothing dangles when the row wraps.
              `wrap-anywhere` + `min-w-0` let long unbroken ids (up to 64 chars) wrap inside narrow screens.
            */}
            <ul className="m-0 flex min-w-0 list-none flex-wrap gap-x-5 gap-y-1.5 p-0 text-sm wrap-anywhere text-ink-secondary">
              <li className="min-w-0">
                <strong className="font-semibold text-ink">{device.label || device.device_id}</strong>
                {` (${device.device_id})`}
              </li>
              <li>{`${t.fwLabel}: ${device.fw_version ?? t.unknown}`}</li>
              <li>{`${t.wheelLabel}: ${device.track_diameter_mm} mm`}</li>
              <li>{`${t.cutoffLabel}: ${String(device.day_cutoff_hour).padStart(2, '0')}:00 ${selectedTz}`}</li>
              <li>
                {`${t.lastSeenLabel}: ${formatLastSeen(device.last_recv_ts, device.minutes_since_last_seen, selectedTz, t)}`}
              </li>
            </ul>
          </Card>
        )}

        <footer className="rounded-xl bg-surface-subtle px-4 py-3 text-xs leading-relaxed text-ink-secondary">
          {t.disclaimer}
        </footer>
      </div>
    </main>
  );
}
