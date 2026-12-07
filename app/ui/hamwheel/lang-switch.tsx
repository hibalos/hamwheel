import type * as React from 'react';
import { SegmentedNav } from '../primitives/index.js';
import { buildLangUrl, type DashboardLang, type UiStrings } from './i18n.js';

const LANG_LABELS: Record<DashboardLang, string> = { en: 'EN', ja: '日本語' };

export function LangSwitch({
  lang,
  t,
  deviceId,
  timeZone,
}: {
  lang: DashboardLang;
  t: UiStrings;
  deviceId?: string;
  timeZone?: string;
}): React.JSX.Element {
  return (
    <SegmentedNav
      ariaLabel={t.languageSwitchAria}
      items={(['en', 'ja'] as const).map((code) => ({
        key: code,
        label: LANG_LABELS[code],
        href: buildLangUrl(code, deviceId, timeZone),
        active: lang === code,
        lang: code,
        hrefLang: code,
      }))}
    />
  );
}
