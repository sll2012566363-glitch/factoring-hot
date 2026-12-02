import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

// ── Beijing timezone helper ──────────────────────────────────────
export function getBeijingToday(): string {
  const now = new Date();
  const beijingOffset = 8 * 60 * 60 * 1000;
  return new Date(now.getTime() + beijingOffset).toISOString().split('T')[0];
}

// ── Admin Supabase client for public API (bypasses RLS) ────────────
export const adminClient = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

// ── Cursor encoding/decoding (opaque base64 of created_at|id) ──────
export interface Cursor {
  createdAt: string;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`).toString('base64url');
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf-8');
    const parts = decoded.split('|');
    if (parts.length !== 2) return null;
    const [createdAt, id] = parts;
    if (!/^\d{4}-\d{2}-\d{2}T/.test(createdAt) || !Number.isFinite(Date.parse(createdAt))) return null;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    return { createdAt: new Date(createdAt).toISOString(), id };
  } catch {
    return null;
  }
}

// ── ETag generation (simple FNV-1a-inspired hash) ───────────────────
export function generateETag(body: string): string {
  let hash = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    hash = ((hash << 5) - hash) + ch;
    hash |= 0;
  }
  return `"${(hash >>> 0).toString(16)}"`;
}

/** Return 304 if ETag matches, null otherwise */
export function checkETagMatch(request: NextRequest, etag: string): NextResponse | null {
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch && ifNoneMatch === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: { 'ETag': etag, 'Cache-Control': 'public, max-age=60, s-maxage=60', 'Access-Control-Allow-Origin': '*' },
    });
  }
  return null;
}

// ── Rate limiter: Upstash Redis (cross-instance) + in-memory fallback ──
interface RateEntry {
  count: number;
  windowStart: number;
}

const rateMap = new Map<string, RateEntry>();
const RATE_WINDOW_MS = 60_000; // 1 minute window
const RATE_LIMIT = Math.min(Math.max(Number(process.env.PUBLIC_API_RATE_LIMIT) || 60, 10), 600);
const MAX_RATE_KEYS = 10_000;
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const RATE_REDIS_TIMEOUT_MS = 1_500;

function getClientIP(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}

/**
 * Fixed-window counter in Upstash Redis via the REST pipeline API.
 * Returns the hit count for the current window, or null when Redis is
 * unavailable (not configured, timeout, error) so the caller can fall
 * back to the in-memory limiter.
 */
async function redisRateIncrement(ip: string): Promise<number | null> {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return null;
  try {
    const windowKey = `rl:${ip}:${Math.floor(Date.now() / RATE_WINDOW_MS)}`;
    const response = await fetch(`${UPSTASH_URL}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', windowKey],
        ['EXPIRE', windowKey, '120'],
      ]),
      signal: AbortSignal.timeout(RATE_REDIS_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json() as Array<{ result?: unknown }>;
    const count = data?.[0]?.result;
    return typeof count === 'number' ? count : null;
  } catch {
    return null;
  }
}

function rateLimitResponse(): NextResponse {
  return NextResponse.json(
    { error: `Rate limit exceeded. Max ${RATE_LIMIT} requests per minute.` },
    {
      status: 429,
      headers: {
        'Retry-After': '60',
        'X-RateLimit-Limit': String(RATE_LIMIT),
        'X-RateLimit-Remaining': '0',
      },
    }
  );
}

export async function checkRateLimit(request: NextRequest): Promise<NextResponse | null> {
  const ip = getClientIP(request);

  // Cross-instance enforcement via Redis; on failure or when not configured,
  // degrade to the in-memory counter (single-instance safety net only).
  const redisCount = await redisRateIncrement(ip);
  if (redisCount !== null) {
    return redisCount > RATE_LIMIT ? rateLimitResponse() : null;
  }

  const now = Date.now();
  if (rateMap.size > MAX_RATE_KEYS || Math.random() < 0.01) {
    for (const [key, value] of rateMap) {
      if (now - value.windowStart > RATE_WINDOW_MS) rateMap.delete(key);
    }
  }
  const entry = rateMap.get(ip);

  if (!entry || now - entry.windowStart > RATE_WINDOW_MS) {
    rateMap.set(ip, { count: 1, windowStart: now });
    return null;
  }

  entry.count++;
  return entry.count > RATE_LIMIT ? rateLimitResponse() : null;
}

// ── Standard JSON response builder ─────────────────────────────────
export function jsonResponse(body: unknown, request: NextRequest, extraHeaders?: Record<string, string>): NextResponse {
  const bodyStr = JSON.stringify(body);
  // generatedAt is response metadata, not a content change. Including the
  // current clock made conditional GETs miss forever even for identical data.
  const stableBody = body && typeof body === 'object' && !Array.isArray(body)
    ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'generatedAt'))
    : body;
  const etag = `W/${generateETag(JSON.stringify(stableBody))}`;

  // Check ETag first
  const notModified = checkETagMatch(request, etag);
  if (notModified) return notModified;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'ETag': etag,
    'Cache-Control': 'public, max-age=60, s-maxage=60',
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  };

  return new NextResponse(bodyStr, { status: 200, headers });
}

// ── RSS XML helpers ────────────────────────────────────────────────
function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** CDATA 里只需要拆掉结束标记，其余字符原样保留。 */
function cdata(str: string): string {
  return `<![CDATA[${str.replace(/]]>/g, ']]]]><![CDATA[>')}]]>`;
}

export interface RssItem {
  title: string;
  /** 条目链接：一律指向站内阅读页 */
  link: string;
  /** 纯文本摘要；与 descriptionHtml 二选一 */
  description?: string;
  /** 带 HTML 的摘要（走 CDATA），用于放"原文链接"这类块 */
  descriptionHtml?: string;
  /** 全文（content:encoded），仅全文版 feed 使用 */
  contentHtml?: string;
  pubDate: string;
  guid: string;
  category?: string;
}

export function buildRssFeed(opts: {
  title: string;
  link: string;
  /** feed 自身地址，写进 atom:link rel=self */
  selfLink?: string;
  description: string;
  items: RssItem[];
}): string {
  const { title, link, selfLink, description, items } = opts;

  // lastBuildDate 不取"现在"：每次请求都变的话，ETag 永远对不上，
  // 阅读器就再也拿不到 304，等于每 30 分钟白下一次全量。
  const newest = items
    .map(item => Date.parse(item.pubDate))
    .filter(t => Number.isFinite(t))
    .sort((a, b) => b - a)[0];

  const rssItems = items.map(item => `
    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.link)}</link>
      <description>${cdata(item.descriptionHtml || item.description || '')}</description>
      ${item.contentHtml ? `<content:encoded>${cdata(item.contentHtml)}</content:encoded>` : ''}
      <pubDate>${new Date(item.pubDate).toUTCString()}</pubDate>
      <guid isPermaLink="false">${escapeXml(item.guid)}</guid>
      ${item.category ? `<category>${escapeXml(item.category)}</category>` : ''}
    </item>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(link)}</link>
    <description>${escapeXml(description)}</description>
    <language>zh-CN</language>
    ${newest ? `<lastBuildDate>${new Date(newest).toUTCString()}</lastBuildDate>` : ''}
    <atom:link href="${escapeXml(selfLink || link)}" rel="self" type="application/rss+xml"/>
    ${rssItems}
  </channel>
</rss>`;
}

/**
 * RSS 响应：带 ETag，支持 304。
 * 阅读器 30 分钟来问一次，内容没变就只回一个几百字节的 304。
 */
export function rssResponse(request: NextRequest, xml: string): NextResponse {
  const etag = `W/"${generateETag(xml).slice(1)}`;
  const notModified = checkETagMatch(request, etag);
  if (notModified) return notModified;

  return new NextResponse(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'ETag': etag,
      'Cache-Control': 'public, max-age=300, s-maxage=900',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/**
 * 站点自己的地址（用于 feed 里的站内链接）。
 * 优先跟随请求域名，Vercel 与 WorkBuddy 云托管各用各的，不会把阅读器引到另一边。
 */
export function siteOrigin(request: NextRequest): string {
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return process.env.NEXT_PUBLIC_SITE_URL || 'https://factoring-hot.vercel.app';
  const proto =
    request.headers.get('x-forwarded-proto') ||
    (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

/** 站内阅读页地址。feed 条目一律指这里，原文链接放进摘要。 */
export function articlePermalink(origin: string, id: string): string {
  return `${origin}/article/${id}`;
}

/** 摘要块：正文摘要 + 原文链接（阅读器里可直接点出去）。 */
export function itemDescriptionHtml(summary: string, originalUrl: string | null | undefined): string {
  const text = (summary || '').trim();
  const parts: string[] = [];
  if (text) parts.push(`<p>${escapeHtml(text)}</p>`);
  if (originalUrl) {
    parts.push(`<p>原文：<a href="${escapeHtml(originalUrl)}">${escapeHtml(originalUrl)}</a></p>`);
  }
  return parts.join('');
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
