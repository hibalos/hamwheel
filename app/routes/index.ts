import { defineHandler } from 'void';
import { checkViewerAuth, timingSafeEqual } from '../core/auth.js';
import { isValidTimeZone } from '../core/time.js';
import { DomainError } from '../core/types.js';
import {
  getUiStrings,
  normalizeLang,
  renderDashboardHtml,
  renderLoginHtml,
  resolveDashboardLang,
  resolveDashboardTimeZone,
} from '../lib/dashboard.js';
import {
  buildLangCookieHeader,
  buildTzCookieHeader,
  buildViewerCookieHeader,
  errorResponse,
  getCookieValue,
  LANG_COOKIE_NAME,
  TZ_COOKIE_NAME,
  VIEWER_COOKIE_NAME,
} from '../lib/http.js';
import { createRuntime } from '../lib/runtime.js';

export const GET = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    const isHttps = new URL(c.req.url).protocol === 'https:';
    const cookieHeader = c.req.header('cookie');
    const queryLang = c.req.query('lang');
    const explicitLang = normalizeLang(queryLang);
    const lang = resolveDashboardLang({
      queryLang,
      cookieLang: getCookieValue(cookieHeader, LANG_COOKIE_NAME),
      acceptLanguage: c.req.header('accept-language'),
    });

    const queryTz = c.req.query('tz');
    const cookieTz = getCookieValue(cookieHeader, TZ_COOKIE_NAME);
    const explicitTz = isValidTimeZone(queryTz) ? queryTz.trim() : null;
    const timezoneOverride =
      explicitTz ?? (isValidTimeZone(cookieTz) ? cookieTz.trim() : undefined);
    const timezone = resolveDashboardTimeZone({
      queryTz,
      cookieTz,
      defaultTz: config.timezone,
    });

    const headers = new Headers({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
    });
    if (explicitLang) {
      headers.append('Set-Cookie', buildLangCookieHeader(explicitLang, isHttps));
    }
    if (explicitTz) {
      headers.append('Set-Cookie', buildTzCookieHeader(explicitTz, isHttps));
    }

    const cookieToken = getCookieValue(cookieHeader, VIEWER_COOKIE_NAME);
    const auth = checkViewerAuth(c.req.header('authorization'), cookieToken, config.viewerToken);

    if (!auth.authenticated) {
      return new Response(renderLoginHtml(undefined, lang), {
        status: 401,
        headers,
      });
    }

    const deviceId = c.req.query('device_id') || undefined;
    const data = await service.getDashboardData(deviceId, Date.now(), timezoneOverride);
    const html = renderDashboardHtml(data, {
      viewerAuthEnabled: Boolean(config.viewerToken && config.viewerToken.trim() !== ''),
      lang,
      timezone: data.selectedDevice?.timezone ?? timezone,
    });

    return new Response(html, {
      status: 200,
      headers,
    });
  } catch (err) {
    return errorResponse(err);
  }
});

export const POST = defineHandler(async (c) => {
  try {
    const { config } = createRuntime();
    const isHttps = new URL(c.req.url).protocol === 'https:';
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw new DomainError(
        'VALIDATION_ERROR',
        400,
        'Expected application/x-www-form-urlencoded or multipart/form-data body',
      );
    }
    const action = String(formData.get('action') ?? 'login');
    const cookieHeader = c.req.header('cookie');
    const lang = resolveDashboardLang({
      queryLang: String(formData.get('lang') ?? ''),
      cookieLang: getCookieValue(cookieHeader, LANG_COOKIE_NAME),
      acceptLanguage: c.req.header('accept-language'),
    });
    const formTz = String(formData.get('tz') ?? '');
    const cookieTz = getCookieValue(cookieHeader, TZ_COOKIE_NAME);
    const explicitOrCookieTz = isValidTimeZone(formTz)
      ? formTz.trim()
      : isValidTimeZone(cookieTz)
        ? cookieTz.trim()
        : null;

    const redirectParams = new URLSearchParams({ lang });
    if (explicitOrCookieTz) {
      redirectParams.set('tz', explicitOrCookieTz);
    }

    if (action === 'logout') {
      const headers = new Headers({ Location: `/?${redirectParams.toString()}` });
      headers.append('Set-Cookie', buildViewerCookieHeader('', isHttps, true));
      headers.append('Set-Cookie', buildLangCookieHeader(lang, isHttps));
      if (explicitOrCookieTz) {
        headers.append('Set-Cookie', buildTzCookieHeader(explicitOrCookieTz, isHttps));
      }
      return new Response(null, { status: 303, headers });
    }

    const submittedToken = String(formData.get('token') ?? '');
    if (
      !config.viewerToken ||
      !submittedToken ||
      !timingSafeEqual(submittedToken, config.viewerToken)
    ) {
      return new Response(renderLoginHtml(getUiStrings(lang).invalidToken, lang), {
        status: 401,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'private, no-store',
        },
      });
    }

    const headers = new Headers({ Location: `/?${redirectParams.toString()}` });
    headers.append('Set-Cookie', buildViewerCookieHeader(submittedToken, isHttps, false));
    headers.append('Set-Cookie', buildLangCookieHeader(lang, isHttps));
    if (explicitOrCookieTz) {
      headers.append('Set-Cookie', buildTzCookieHeader(explicitOrCookieTz, isHttps));
    }
    return new Response(null, { status: 303, headers });
  } catch (err) {
    return errorResponse(err);
  }
});
