// Public dashboard contract used by routes and tests; implementation lives in `ui/hamwheel/`.
export {
  COMMON_TIMEZONES,
  getUiStrings,
  normalizeLang,
  resolveDashboardLang,
  resolveDashboardTimeZone,
  type DashboardLang,
  type UiStrings,
} from '../ui/hamwheel/i18n.js';
export { renderDashboardHtml, renderLoginHtml } from '../ui/hamwheel/render.js';
