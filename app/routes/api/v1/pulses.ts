import { defineHandler } from 'void';
import { extractBearerToken } from '../../../core/auth.js';
import { DomainError } from '../../../core/types.js';
import { errorResponse, readJsonBodyWithLimit } from '../../../lib/http.js';
import { createRuntime } from '../../../lib/runtime.js';

export const POST = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    if (!config.enablePulsesApi) {
      return Response.json(
        {
          error: {
            code: 'DISABLED',
            message: 'POST /api/v1/pulses is disabled; set ENABLE_PULSES_API=true for local development',
          },
        },
        { status: 403 },
      );
    }

    const authHeader = c.req.header('authorization');
    if (!extractBearerToken(authHeader)) {
      throw new DomainError('UNAUTHORIZED', 401, 'Missing or invalid Authorization Bearer token');
    }

    const { body, byteLength } = await readJsonBodyWithLimit(c.req.raw, 512 * 1024);
    const result = await service.ingestPulses(body, byteLength, authHeader);
    return Response.json(result, { status: 200 });
  } catch (err) {
    return errorResponse(err);
  }
});
