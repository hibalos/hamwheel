import { defineHandler } from 'void';
import { buildOpenApiDocument } from '../../../core/openapi.js';

export const GET = defineHandler(async (c) => {
  const origin = new URL(c.req.url).origin;
  const doc = buildOpenApiDocument(origin);
  return new Response(JSON.stringify(doc), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
});
