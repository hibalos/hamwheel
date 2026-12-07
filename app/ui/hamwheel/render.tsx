import type { DashboardData } from '../../core/types.js';
import { renderDocumentHtml } from '../primitives/index.js';
import stylesheet from '../styles.css?inline';
import { DashboardPage } from './dashboard-page.js';
import { getUiStrings, type DashboardLang } from './i18n.js';
import { LoginPage } from './login-page.js';

export function renderLoginHtml(errorMessage?: string, lang: DashboardLang = 'en'): string {
  return renderDocumentHtml(<LoginPage lang={lang} errorMessage={errorMessage} />, {
    lang,
    title: getUiStrings(lang).loginPageTitle,
    css: stylesheet,
  });
}

export function renderDashboardHtml(
  data: DashboardData,
  options: { viewerAuthEnabled: boolean; lang?: DashboardLang; timezone?: string },
): string {
  const lang = options.lang ?? 'en';
  return renderDocumentHtml(
    <DashboardPage data={data} viewerAuthEnabled={options.viewerAuthEnabled} lang={lang} timezone={options.timezone} />,
    { lang, title: getUiStrings(lang).pageTitle, css: stylesheet },
  );
}
