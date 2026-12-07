import { defineHandler } from 'void';
import { verifyCronAuth } from '../../../../core/auth.js';
import { parseDateString } from '../../../../core/time.js';
import { DomainError } from '../../../../core/types.js';
import { errorResponse, readOptionalJsonBody } from '../../../../lib/http.js';
import { createRuntime } from '../../../../lib/runtime.js';

export const POST = defineHandler(async (c) => {
  try {
    const { config, service } = createRuntime();
    verifyCronAuth(c.req.header('authorization'), config.cronSecret, config.allowDevCron);

    const payload = await readOptionalJsonBody(c.req.raw);
    let day: string | undefined;
    if (payload.day !== undefined) {
      if (typeof payload.day !== 'string') {
        throw new DomainError('VALIDATION_ERROR', 400, 'day must be a YYYY-MM-DD string');
      }
      parseDateString(payload.day);
      day = payload.day;
    }

    const result = await service.runDailyCron({ day });
    return Response.json(result, { status: 200 });
  } catch (err) {
    return errorResponse(err);
  }
});
