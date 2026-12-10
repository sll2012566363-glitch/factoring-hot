import { NextRequest, NextResponse } from 'next/server';
import { API_VERSION, CATEGORIES, SITE_NAME, originFromHeaders, link } from '@/lib/agent-config';
import { rateLimitFor } from '@/lib/public-api-utils';

export const dynamic = 'force-dynamic';

/**
 * GET /openapi-v1.json
 *
 * v1 的 OpenAPI 3.1 定义。字段与错误码以本文件为准——实现改了这里必须跟着改，
 * 否则 Agent 按文档写的代码会直接 400。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);
  const categoryIds = CATEGORIES.map(c => c.id);

  const itemsResponse = {
    type: 'object',
    properties: {
      schemaVersion: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            title: { type: 'string' },
            url: { type: ['string', 'null'], description: '原文链接' },
            permalink: { type: 'string', description: '站内阅读页（推荐引用这个）' },
            source: { type: ['string', 'null'], description: '信源名称' },
            publishedAt: { type: 'string', format: 'date-time' },
            summary: { type: ['string', 'null'] },
            category: { type: 'string', enum: categoryIds },
            score: { type: 'number', description: '内部关注度原始分，非质量评级' },
            contentTier: { type: 'string', enum: ['full', 'summary', 'external'] },
          },
        },
      },
      total: { type: 'integer' },
      nextCursor: { type: ['string', 'null'] },
      hasMore: { type: 'boolean' },
      page: {
        type: 'object',
        properties: {
          count: { type: 'integer' },
          hasMore: { type: 'boolean' },
          nextCursor: { type: ['string', 'null'] },
        },
      },
      generatedAt: { type: 'string', format: 'date-time' },
    },
  };

  const reportResponse = {
    type: 'object',
    properties: {
      schemaVersion: { type: 'string' },
      report: { type: ['object', 'null'] },
      generatedAt: { type: 'string', format: 'date-time' },
    },
  };

  const errorResponse = {
    type: 'object',
    properties: {
      error: { type: 'string' },
      code: { type: 'string' },
      publish_at: { type: 'string', description: '未到出刊时间时的预计发布时间（+08:00）' },
    },
  };

  const sharecodeParam = {
    name: 'sharecode',
    in: 'query',
    required: false,
    schema: { type: 'string' },
    description: '云托管访问控制码。访问 factoring-hot-news.app.workbuddy.host 时必填（缺了网关直接 403），Vercel 镜像可省略。',
  };

  const etagParam = {
    name: 'If-None-Match',
    in: 'header',
    required: false,
    schema: { type: 'string' },
    description: '带上上次响应的 ETag；内容没变时返回 304',
  };

  const spec = {
    openapi: '3.1.0',
    info: {
      title: `${SITE_NAME} API`,
      version: API_VERSION,
      description:
        '供应链金融行业资讯聚合站的公开接口。匿名只读，无需 API Key。'
        + '标题与摘要为对原文的整理，引用前请用 url 回原文核对。',
      license: { name: '内容版权归原作者与信源所有' },
    },
    // 不把 sharecode 拼进 servers.url：OpenAPI 客户端会把路径追加到 url 后面，
    // `...?sharecode=X/items` 是坏地址。改成声明成 query 参数，代码生成器自己会带上。
    servers: [
      {
        url: `${origin}/api/v1`,
        description: '云托管主站。访问该域名时每个请求都要带 ?sharecode=（见各处参数的 sharecode 项）；Vercel 镜像不需要。',
      },
    ],
    tags: [
      { name: '资讯' },
      { name: '热点' },
      { name: '日报' },
      { name: '周报' },
      { name: '月报' },
      { name: '给 AI 助手' },
    ],
    paths: {
      '/items': {
        get: {
          tags: ['资讯'],
          summary: '精选或全部终审动态',
          parameters: [
            { name: 'mode', in: 'query', schema: { type: 'string', enum: ['selected', 'all'], default: 'all' } },
            { name: 'window', in: 'query', schema: { type: 'string', enum: ['24h', '7d'] }, description: '与 since 二选一，since 优先' },
            { name: 'since', in: 'query', schema: { type: 'string', format: 'date-time' } },
            { name: 'category', in: 'query', schema: { type: 'string', enum: categoryIds } },
            { name: 'q', in: 'query', schema: { type: 'string' }, description: '标题、摘要、正文关键词' },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
            { name: 'cursor', in: 'query', schema: { type: 'string' }, description: '上次响应的 nextCursor' },
            etagParam,
          ],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: itemsResponse } } },
            304: { description: '内容未变化' },
            400: { description: '参数不合法', content: { 'application/json': { schema: errorResponse } } },
            429: { description: `超出限流（${rateLimitFor('api')} 次/分钟/IP，RSS 为 ${rateLimitFor('feed')}）`, headers: { 'Retry-After': { schema: { type: 'string' } }, 'X-RateLimit-Limit': { schema: { type: 'string' } }, 'X-RateLimit-Scope': { schema: { type: 'string' } } } },
          },
        },
      },
      '/hot-topics': {
        get: {
          tags: ['热点'],
          summary: '被多家媒体同时报道的热点事件',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 10 } },
            { name: 'days', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30, default: 7 } },
            etagParam,
          ],
          responses: { 200: { description: 'OK' }, 304: { description: '内容未变化' } },
        },
      },
      '/dailies/latest': {
        get: {
          tags: ['日报'],
          summary: '最新一期日报（每天 18:00 北京时间出刊）',
          parameters: [etagParam],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: reportResponse } } },
            304: { description: '内容未变化' },
            404: { description: '还没有可发布的期次', content: { 'application/json': { schema: errorResponse } } },
          },
        },
      },
      '/dailies/{date}': {
        get: {
          tags: ['日报'],
          summary: '指定日期的日报',
          parameters: [
            { name: 'date', in: 'path', required: true, schema: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } },
            etagParam,
          ],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: reportResponse } } },
            400: { description: '日期格式不对' },
            404: { description: '该期不存在或还没到出刊时间', content: { 'application/json': { schema: errorResponse } } },
          },
        },
      },
      '/weeklies/latest': {
        get: {
          tags: ['周报'],
          summary: '最新一期周度复盘（每周日 18:00 北京时间出刊）',
          parameters: [etagParam],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: reportResponse } } },
            404: { description: '还没有可发布的期次', content: { 'application/json': { schema: errorResponse } } },
          },
        },
      },
      '/monthlies/latest': {
        get: {
          tags: ['月报'],
          summary: '最新一期月度观察（每月最后一天 18:00 北京时间出刊）',
          parameters: [etagParam],
          responses: {
            200: { description: 'OK', content: { 'application/json': { schema: reportResponse } } },
            404: { description: '还没有可发布的期次', content: { 'application/json': { schema: errorResponse } } },
          },
        },
      },
      '/agent': {
        get: {
          tags: ['给 AI 助手'],
          summary: '给 Agent 的使用说明（Markdown）',
          responses: { 200: { description: 'OK', content: { 'text/markdown': { schema: { type: 'string' } } } } },
        },
      },
      '/version': {
        get: {
          tags: ['给 AI 助手'],
          summary: '版本号与端点索引',
          responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
      '/status': {
        get: {
          tags: ['运行状态'],
          summary: '管线与模型健康状态',
          description: 'mode 为 llm / degraded / off / stale / unknown。degraded 表示数据正常但模型未参与评分；off 表示后台开关主动关闭了某类模型调用，后者是人为决定、不是故障。',
          responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object' } } } } },
        },
      },
    },
    components: {
      headers: {
        ETag: { schema: { type: 'string' }, description: '弱 ETag，可用于 If-None-Match' },
      },
    },
  };

  // 所有 operation 都补一条 sharecode 参数，避免代码生成器生成的客户端一律 403。
  for (const item of Object.values(spec.paths as Record<string, Record<string, any>>)) {
    for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
      const op = item[method];
      if (!op) continue;
      op.parameters = Array.isArray(op.parameters) ? [...op.parameters, sharecodeParam] : [sharecodeParam];
    }
  }

  return new NextResponse(JSON.stringify(spec, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
