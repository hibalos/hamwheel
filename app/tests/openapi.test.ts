import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../core/openapi.js';
import { NON_MEDICAL_DISCLAIMER } from '../core/types.js';
import { GET as openapiGet } from '../routes/api/v1/openapi.json.js';

async function callOpenApiGet(request: Request): Promise<Response> {
  const ctx = {
    req: {
      raw: request,
      url: request.url,
      header: (name: string) => request.headers.get(name) ?? undefined,
    },
  } as unknown as Parameters<typeof openapiGet>[0];
  return (await openapiGet(ctx)) as Response;
}

describe('core/openapi and GET /api/v1/openapi.json', () => {
  it('builds a read-only OpenAPI 3.1.0 document with exactly the 4 read-only paths and no secrets or write endpoints', () => {
    const doc = buildOpenApiDocument('https://hamwheel.example.com/');

    expect(doc.openapi).toBe('3.1.0');
    expect(doc.servers).toEqual([{ url: 'https://hamwheel.example.com' }]);
    expect(JSON.stringify(doc)).toContain(NON_MEDICAL_DISCLAIMER);

    const components = doc.components as {
      securitySchemes: Record<string, { type: string; scheme: string }>;
    };
    expect(components.securitySchemes.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });

    const paths = doc.paths as Record<string, unknown>;
    expect(Object.keys(paths).sort()).toEqual([
      '/api/v1/health',
      '/api/v1/mcp',
      '/api/v1/summary',
      '/api/v1/trend',
    ]);

    const serialized = JSON.stringify(doc);
    expect(serialized).not.toContain('/api/v1/bins');
    expect(serialized).not.toContain('/api/v1/pulses');
    expect(serialized).not.toContain('/api/v1/internal/cron');
    expect(serialized).not.toContain('VIEWER_TOKEN');
    expect(serialized).not.toContain('CRON_SECRET');
    expect(serialized).not.toContain('DEVICE_TOKENS');
  });

  it('serves GET /api/v1/openapi.json without auth, with UTF-8 JSON content-type and public cache headers', async () => {
    const res = await callOpenApiGet(new Request('https://wheel.example.org/api/v1/openapi.json'));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');

    const parsed = (await res.json()) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<string, unknown>;
    };
    expect(parsed.openapi).toBe('3.1.0');
    expect(parsed.servers).toEqual([{ url: 'https://wheel.example.org' }]);
    expect(Object.keys(parsed.paths).sort()).toEqual([
      '/api/v1/health',
      '/api/v1/mcp',
      '/api/v1/summary',
      '/api/v1/trend',
    ]);
  });
});
