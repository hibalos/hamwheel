import { defineHandler } from 'void';
import { requireViewerAuth } from '../../../core/auth.js';
import { parseTrendDaysParam } from '../../../core/trend.js';
import { errorResponse, getCookieValue, VIEWER_COOKIE_NAME } from '../../../lib/http.js';
import { createRuntime } from '../../../lib/runtime.js';

function withNoStore(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'private, no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const GET = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    const cookieToken = getCookieValue(c.req.header('cookie'), VIEWER_COOKIE_NAME);
    requireViewerAuth(c.req.header('authorization'), cookieToken, config.viewerToken);

    const deviceId = c.req.query('device_id') || undefined;
    const days = parseTrendDaysParam(c.req.query('days'));
    const timezone = c.req.query('tz') || undefined;
    const trend = await service.getActivityTrend({ deviceId, days, timezone });
    return Response.json(trend, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return withNoStore(errorResponse(err));
  }
});
