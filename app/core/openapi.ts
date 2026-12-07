import { TREND_DEFAULT_DAYS, TREND_MAX_DAYS } from './trend.js';
import { NON_MEDICAL_DISCLAIMER } from './types.js';

/**
 * Builds an OpenAPI 3.1.0 specification covering only the read-only viewer and
 * agent-facing endpoints (`/api/v1/health`, `/api/v1/summary`, `/api/v1/trend`, `/api/v1/mcp`).
 */
export function buildOpenApiDocument(serverUrl: string): Record<string, unknown> {
  const normalizedServerUrl = serverUrl.replace(/\/+$/, '');

  return {
    openapi: '3.1.0',
    info: {
      title: 'Hamwheel Read-Only Agent API',
      version: '0.1.0',
      description: `Read-only hamster wheel activity API for AI agents and automated observers. ${NON_MEDICAL_DISCLAIMER}`,
    },
    servers: [{ url: normalizedServerUrl }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Optional viewer bearer token required when viewer authentication is enabled.',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string' },
                message: { type: 'string' },
              },
            },
          },
        },
        HealthDeviceStatus: {
          type: 'object',
          required: [
            'device_id',
            'label',
            'fw_version',
            'last_seq',
            'last_recv_ts',
            'offline',
            'minutes_since_last_seen',
            'track_diameter_mm',
            'timezone',
            'day_cutoff_hour',
          ],
          properties: {
            device_id: { type: 'string' },
            label: { type: 'string' },
            fw_version: { type: ['string', 'null'] },
            last_seq: { type: 'integer' },
            last_recv_ts: { type: ['integer', 'null'] },
            offline: { type: 'boolean' },
            minutes_since_last_seen: { type: ['integer', 'null'] },
            track_diameter_mm: { type: 'number' },
            timezone: { type: 'string' },
            day_cutoff_hour: { type: 'integer' },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['ok'],
          properties: {
            ok: { type: 'boolean', const: true },
            timestamp: { type: 'string', format: 'date-time' },
            devices: {
              type: 'array',
              items: { $ref: '#/components/schemas/HealthDeviceStatus' },
            },
            webhook_queue: {
              type: 'object',
              required: ['pending', 'failed', 'sent'],
              properties: {
                pending: { type: 'integer' },
                failed: { type: 'integer' },
                sent: { type: 'integer' },
              },
            },
          },
        },
        AlertItem: {
          type: 'object',
          required: ['code', 'severity', 'message'],
          properties: {
            code: { type: 'string', enum: ['low_activity', 'high_spike', 'offline'] },
            severity: { type: 'string', enum: ['info', 'warning'] },
            message: { type: 'string' },
            details: { type: 'object', additionalProperties: { type: ['number', 'string', 'null'] } },
          },
        },
        DailyMetrics: {
          type: 'object',
          required: [
            'total_rev',
            'distance_m',
            'active_minutes',
            'session_count',
            'max_speed_mps',
            'max_speed_kmh',
            'vs_prev_day_pct',
            'vs_median_7d_pct',
          ],
          properties: {
            total_rev: { type: 'integer' },
            distance_m: { type: 'number' },
            active_minutes: { type: 'integer' },
            session_count: { type: 'integer' },
            max_speed_mps: { type: ['number', 'null'] },
            max_speed_kmh: { type: ['number', 'null'] },
            vs_prev_day_pct: { type: ['number', 'null'] },
            vs_median_7d_pct: { type: ['number', 'null'] },
          },
        },
        DailySummaryResponse: {
          type: 'object',
          required: [
            'device_id',
            'day',
            'timezone',
            'window_start',
            'window_end',
            'metrics',
            'hourly_distance_m',
            'alerts',
            'summary_text',
            'disclaimer',
          ],
          properties: {
            device_id: { type: 'string' },
            day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            timezone: { type: 'string' },
            window_start: { type: 'string', format: 'date-time' },
            window_end: { type: 'string', format: 'date-time' },
            metrics: { $ref: '#/components/schemas/DailyMetrics' },
            hourly_distance_m: {
              type: 'array',
              items: { type: 'number' },
            },
            alerts: {
              type: 'array',
              items: { $ref: '#/components/schemas/AlertItem' },
            },
            summary_text: { type: ['string', 'null'] },
            disclaimer: { type: 'string' },
          },
        },
        TrendDay: {
          type: 'object',
          required: [
            'day',
            'total_rev',
            'distance_m',
            'active_minutes',
            'session_count',
            'max_speed_mps',
            'vs_median_7d_pct',
            'alert_codes',
          ],
          properties: {
            day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            total_rev: { type: 'integer' },
            distance_m: { type: 'number' },
            active_minutes: { type: 'integer' },
            session_count: { type: 'integer' },
            max_speed_mps: { type: ['number', 'null'] },
            vs_median_7d_pct: { type: ['number', 'null'] },
            alert_codes: {
              type: 'array',
              items: { type: 'string', enum: ['low_activity', 'high_spike', 'offline'] },
            },
          },
        },
        ActivityTrendResponse: {
          type: 'object',
          required: [
            'device_id',
            'timezone',
            'days_requested',
            'start_day',
            'end_day',
            'days',
            'totals',
            'median_distance_m',
            'disclaimer',
          ],
          properties: {
            device_id: { type: 'string' },
            timezone: { type: 'string' },
            days_requested: { type: 'integer', minimum: 1, maximum: TREND_MAX_DAYS },
            start_day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            end_day: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            days: {
              type: 'array',
              items: { $ref: '#/components/schemas/TrendDay' },
            },
            totals: {
              type: 'object',
              required: ['distance_m', 'active_minutes', 'days_with_data'],
              properties: {
                distance_m: { type: 'number' },
                active_minutes: { type: 'integer' },
                days_with_data: { type: 'integer' },
              },
            },
            median_distance_m: { type: ['number', 'null'] },
            disclaimer: { type: 'string' },
          },
        },
        JsonRpcRequest: {
          type: 'object',
          required: ['jsonrpc', 'method'],
          properties: {
            jsonrpc: { type: 'string', const: '2.0' },
            id: { type: ['string', 'number'] },
            method: {
              type: 'string',
              enum: [
                'initialize',
                'notifications/initialized',
                'notifications/cancelled',
                'ping',
                'tools/list',
                'tools/call',
              ],
            },
            params: { type: 'object', additionalProperties: true },
          },
        },
        JsonRpcResponse: {
          type: 'object',
          required: ['jsonrpc', 'id'],
          properties: {
            jsonrpc: { type: 'string', const: '2.0' },
            id: { type: ['string', 'number', 'null'] },
            result: { type: 'object', additionalProperties: true },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'integer' },
                message: { type: 'string' },
              },
            },
          },
        },
      },
    },
    paths: {
      '/api/v1/health': {
        get: {
          operationId: 'getHealth',
          summary: 'Check service and wheel device health',
          description:
            'Returns `{ ok: true }` unauthenticated, or detailed device status and queue stats when authenticated.',
          security: [{}, { bearerAuth: [] }],
          responses: {
            '200': {
              description: 'Service health status',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/HealthResponse' },
                },
              },
            },
          },
        },
      },
      '/api/v1/summary': {
        get: {
          operationId: 'getDailySummary',
          summary: 'Get a single logical day activity summary',
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'device_id',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'day',
              in: 'query',
              required: false,
              schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            },
            {
              name: 'tz',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Daily activity summary',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/DailySummaryResponse' },
                },
              },
            },
            '400': {
              description: 'Validation error',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '401': {
              description: 'Authentication required',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '404': {
              description: 'Device not found',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
          },
        },
      },
      '/api/v1/trend': {
        get: {
          operationId: 'getActivityTrend',
          summary: 'Get multi-day activity trend over completed days',
          security: [{ bearerAuth: [] }],
          parameters: [
            {
              name: 'device_id',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
            {
              name: 'days',
              in: 'query',
              required: false,
              schema: {
                type: 'integer',
                minimum: 1,
                maximum: TREND_MAX_DAYS,
                default: TREND_DEFAULT_DAYS,
              },
            },
            {
              name: 'tz',
              in: 'query',
              required: false,
              schema: { type: 'string' },
            },
          ],
          responses: {
            '200': {
              description: 'Activity trend across requested completed days',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/ActivityTrendResponse' },
                },
              },
            },
            '400': {
              description: 'Validation error',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '401': {
              description: 'Authentication required',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '404': {
              description: 'Device not found',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
          },
        },
      },
      '/api/v1/mcp': {
        post: {
          operationId: 'postMcpJsonRpc',
          summary: 'Stateless read-only Remote MCP JSON-RPC 2.0 endpoint',
          description:
            'Supports initialize, notifications/initialized, notifications/cancelled, ping, tools/list, and tools/call (Bearer token authentication only; cookies are ignored).',
          security: [{ bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/JsonRpcRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'JSON-RPC 2.0 response',
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/JsonRpcResponse' },
                },
              },
            },
            '202': {
              description: 'Notification accepted with empty body',
            },
            '400': {
              description:
                'Parse/invalid-request JSON-RPC error (-32700 / -32600), unsupported MCP-Protocol-Version header (ErrorResponse), or unsupported notification (empty body)',
              content: {
                'application/json': {
                  schema: {
                    oneOf: [
                      { $ref: '#/components/schemas/JsonRpcResponse' },
                      { $ref: '#/components/schemas/ErrorResponse' },
                    ],
                  },
                },
              },
            },
            '401': {
              description: 'Bearer authentication required',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '403': {
              description: 'Cross-origin request rejected',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
            '413': {
              description: 'Payload exceeds 16 KiB limit',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
            },
          },
        },
      },
    },
  };
}
