import { defineHandler } from 'void';
import { checkViewerAuth } from '../../../core/auth.js';
import { errorResponse, getCookieValue, VIEWER_COOKIE_NAME } from '../../../lib/http.js';
import { createRuntime } from '../../../lib/runtime.js';

export const GET = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    const cookieToken = getCookieValue(c.req.header('cookie'), VIEWER_COOKIE_NAME);
    const auth = checkViewerAuth(c.req.header('authorization'), cookieToken, config.viewerToken);
    const health = await service.getHealth(auth.authenticated);
    return Response.json(health, {
      status: 200,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return errorResponse(err);
  }
});
