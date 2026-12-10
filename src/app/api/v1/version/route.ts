import { NextRequest, NextResponse } from 'next/server';
import {
  API_VERSION,
  CATEGORIES,
  V1_ENDPOINTS,
  RSS_FEEDS,
  MCP_TOOLS,
  SITE_NAME,
  originFromHeaders,
  link,
} from '@/lib/agent-config';
import { checkRateLimit, rateLimitFor } from '@/lib/public-api-utils';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/version
 *
 * 版本号与端点索引（机器可读）。Skill 与 MCP 客户端可用它判断服务是否更新。
 */
export async function GET(request: NextRequest) {
  const limited = await checkRateLimit(request);
  if (limited) return limited;

  const origin = originFromHeaders(request.headers);

  return new NextResponse(
    JSON.stringify(
      {
        name: `${SITE_NAME} API`,
        version: API_VERSION,
        schemaVersion: '1',
        anonymous: true,
        requiresKey: false,
        siteUrl: origin,
        agentDoc: `${link(origin, '/api/v1/agent')}`,
        llmsTxt: `${link(origin, '/llms.txt')}`,
        openapi: `${link(origin, '/openapi-v1.json')}`,
        endpoints: V1_ENDPOINTS.map(e => ({
          path: e.path,
          group: e.group,
          summary: e.summary,
          params: e.params || null,
          cadence: e.cadence,
        })),
        feeds: RSS_FEEDS.map(f => ({ name: f.name, path: f.path, description: f.desc })),
        mcp: { path: '/api/mcp', transport: 'streamable-http', tools: MCP_TOOLS.map(t => t.name) },
        categories: CATEGORIES.map(c => ({ id: c.id, name: c.name })),
        rateLimit: {
          requestsPerMinute: rateLimitFor('api'),
          feedsPerMinute: rateLimitFor('feed'),
          imageProxyPerMinute: rateLimitFor('proxy'),
          header: 'Retry-After on 429',
        },
        generatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=300, s-maxage=600',
        'Access-Control-Allow-Origin': '*',
      },
    },
  );
}
