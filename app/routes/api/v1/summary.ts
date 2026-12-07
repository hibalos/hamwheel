import { defineHandler } from 'void';
import { requireViewerAuth } from '../../../core/auth.js';
import { errorResponse, getCookieValue, VIEWER_COOKIE_NAME } from '../../../lib/http.js';
import { createRuntime } from '../../../lib/runtime.js';

export const GET = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    const cookieToken = getCookieValue(c.req.header('cookie'), VIEWER_COOKIE_NAME);
    requireViewerAuth(c.req.header('authorization'), cookieToken, config.viewerToken);

    const day = c.req.query('day') || undefined;
    const deviceId = c.req.query('device_id') || undefined;
    const timezone = c.req.query('tz') || undefined;
    const summary = await service.getSummary({ day, deviceId, timezone });
    return Response.json(summary, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
});
