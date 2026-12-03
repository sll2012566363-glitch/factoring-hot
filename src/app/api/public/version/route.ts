import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, jsonResponse, rateLimitFor } from '@/lib/public-api-utils';

/**
 * GET /api/public/version
 *
 * Returns API version and endpoint index.
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const body = {
    name: '保理 HOT Public API',
    version: '1.0.0',
    description: '保理与供应链金融行业资讯聚合公开 API',
    // /api/public/* 作为兼容入口继续可用，新接入一律走 /api/v1（字段一致，多了报告类接口）。
    latest: {
      version: '2.0.0',
      path: '/api/v1',
      versionEndpoint: '/api/v1/version',
      agentDoc: '/api/v1/agent',
      openapi: '/openapi-v1.json',
      llmsTxt: '/llms.txt',
      mcp: '/api/mcp',
      note: '旧接口继续可用；新项目请直接用 /api/v1。',
    },
    endpoints: {
      items: {
        path: '/api/public/items',
        method: 'GET',
        description: '获取资讯条目（支持分类、搜索、游标分页）',
        params: {
          mode: 'all | selected (default: all)',
          category: 'frontier | industry_model | regulatory | dispute | normative',
          since: 'ISO date string (e.g. 2026-07-01)',
          take: '1-100 (default: 20)',
          cursor: 'opaque cursor from previous response',
          q: 'full-text search in title',
        },
      },
      daily: {
        path: '/api/public/daily',
        method: 'GET',
        description: '获取今日日报',
        params: {
          date: 'YYYY-MM-DD (default: today in Beijing time)',
        },
      },
      dailyByDate: {
        path: '/api/public/daily/{date}',
        method: 'GET',
        description: '获取指定日期的日报',
      },
      hotTopics: {
        path: '/api/public/hot-topics',
        method: 'GET',
        description: '获取热门话题（按多信源覆盖排序）',
        params: {
          take: '1-50 (default: 10)',
          days: 'look-back window 1-30 days (default: 7)',
        },
      },
      feeds: {
        rss: '/feed.xml',
        all: '/feed/all.xml',
        daily: '/feed/daily.xml',
        category: '/feed/category/{category}.xml',
      },
    },
    // 从配置读，不写死：env 一改，这句话就会开始撒谎
    rateLimit: `${rateLimitFor('api')} requests/min/IP for API, ${rateLimitFor('feed')} for feeds, ${rateLimitFor('proxy')} for image proxy`,
    cachePolicy: 'ETag + 304 Not Modified supported, max-age=300',
    siteUrl: process.env.NEXT_PUBLIC_SITE_URL || 'https://factoring-hot.vercel.app',
    generatedAt: new Date().toISOString(),
  };

  return jsonResponse(body, request);
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
      'Access-Control-Max-Age': '86400',
    },
  });
}
