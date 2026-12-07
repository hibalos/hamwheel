import { defineHandler } from 'void';
import { requireViewerAuth } from '../../../core/auth.js';
import {
  handleMcpMessage,
  MCP_MAX_BODY_BYTES,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from '../../../core/mcp.js';
import { DomainError } from '../../../core/types.js';
import { errorResponse, readJsonBodyWithLimit } from '../../../lib/http.js';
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

export const GET = defineHandler(() =>
  Response.json(
    { error: { code: 'VALIDATION_ERROR', message: 'Method not allowed; use POST' } },
    {
      status: 405,
      headers: {
        Allow: 'POST',
        'Cache-Control': 'private, no-store',
      },
    },
  ),
);

export const POST = defineHandler(async (c) => {
  try {
    const originHeader = c.req.header('origin');
    if (originHeader !== undefined) {
      const expectedOrigin = new URL(c.req.url).origin;
      if (originHeader !== expectedOrigin) {
        return withNoStore(
          Response.json(
            { error: { code: 'FORBIDDEN', message: 'Cross-origin request forbidden' } },
            { status: 403 },
          ),
        );
      }
    }

    const { config, service } = createRuntime();
    requireViewerAuth(c.req.header('authorization'), null, config.viewerToken);

    const protocolVersionHeader = c.req.header('mcp-protocol-version');
    if (
      protocolVersionHeader !== undefined &&
      !MCP_SUPPORTED_PROTOCOL_VERSIONS.has(protocolVersionHeader.trim())
    ) {
      return withNoStore(
        Response.json(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Unsupported MCP-Protocol-Version header',
            },
          },
          { status: 400 },
        ),
      );
    }

    let parsedBody: unknown;
    try {
      const { body } = await readJsonBodyWithLimit(c.req.raw, MCP_MAX_BODY_BYTES);
      parsedBody = body;
    } catch (err) {
      if (err instanceof DomainError && err.code === 'VALIDATION_ERROR') {
        return withNoStore(
          Response.json(
            { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
            { status: 400 },
          ),
        );
      }
      throw err;
    }

    const result = await handleMcpMessage(parsedBody, { service });
    if (result.body === null) {
      return withNoStore(new Response(null, { status: result.status }));
    }
    return withNoStore(Response.json(result.body, { status: result.status }));
  } catch (err) {
    return withNoStore(errorResponse(err));
  }
});
