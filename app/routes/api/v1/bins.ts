import { defineHandler } from 'void';
import { extractBearerToken } from '../../../core/auth.js';
import { DEFAULT_MAX_PAYLOAD_BYTES, DomainError } from '../../../core/types.js';
import { errorResponse, readJsonBodyWithLimit } from '../../../lib/http.js';
import { createRuntime } from '../../../lib/runtime.js';

export const POST = defineHandler(async (c) => {
  try {
    const authHeader = c.req.header('authorization');
    if (!extractBearerToken(authHeader)) {
      throw new DomainError('UNAUTHORIZED', 401, 'Missing or invalid Authorization Bearer token');
    }
    const { body, byteLength } = await readJsonBodyWithLimit(
      c.req.raw,
      DEFAULT_MAX_PAYLOAD_BYTES,
    );
    const { service } = createRuntime();
    const result = await service.ingestBins(body, byteLength, authHeader);
    return Response.json(result, { status: 200 });
  } catch (err) {
    return errorResponse(err);
  }
});
