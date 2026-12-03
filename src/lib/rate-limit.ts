/**
 * 限流的口径（纯函数，可在 Node 里直接测）。
 *
 * 为什么单独成文件：这里定的是「谁在什么范围内、每分钟能打多少下」，
 * 一旦写死在 limiter 里，就没法验证 env 覆盖与夹取是否真的生效，
 * 而这类参数错了不会报错——只会悄悄把正常读者挡在门外，或者形同虚设。
 *
 * 三个预算分开算，各有各的理由：
 *   api   —— JSON 接口（/api/v1/*、/api/public/*），一次请求一次查询
 *   feed  —— RSS（/feed/*），阅读器批量拉，一次订阅会把 6 个 feed 一起取走
 *   proxy —— 图片代理（/api/img-proxy），一篇文章页就要十几张图
 * 如果共用一个计数器，读一篇带图文章就会把「查接口」的额度耗光。
 */

export type RateLimitScope = 'api' | 'feed' | 'proxy' | 'admin' | 'admin-test';

export type RateLimitScopeList = RateLimitScope[];

export const RATE_LIMITS: RateLimitScopeList = ['api', 'feed', 'proxy', 'admin', 'admin-test'];

export const WINDOW_MS = 60_000;

/** 夹取区间：10 太容易误伤（一个页面就要几个请求），600 之后再限就没意义了。 */
export const MIN_LIMIT = 10;
export const MAX_LIMIT = 600;

/** 各范围的默认额度（每分钟）。 */
export const DEFAULT_LIMITS: Record<RateLimitScope, number> = {
  api: 60,
  feed: 120,
  proxy: 240,
  admin: 60,
  // ai-models/test 会代发真实的大模型请求（20 秒超时、消耗真实额度），是唯一会花钱的后台接口，
  // 所以单独压到 5 次/分钟。注意：这个默认值不经过 clampLimit（没配 env 时直接取 fallback），
  // 因此允许低于 MIN_LIMIT；一旦有人配了 env，就会被夹到 10。
  'admin-test': 5,
};

/** 对应的环境变量名，写在这里是为了文档和代码不会各说各的。 */
export const LIMIT_ENV_KEYS: Record<RateLimitScope, string> = {
  api: 'PUBLIC_API_RATE_LIMIT',
  feed: 'PUBLIC_FEED_RATE_LIMIT',
  proxy: 'PUBLIC_IMG_PROXY_RATE_LIMIT',
  admin: 'ADMIN_RATE_LIMIT',
  'admin-test': 'ADMIN_TEST_RATE_LIMIT',
};

/** 把 env 里的字符串夹成合法额度；非法或缺失一律回落到默认值。 */
export function clampLimit(raw: string | number | null | undefined, fallback: number): number {
  const value = Number(raw);
  // Number('') === 0、Number(undefined) === NaN —— 这两种都当「没配」，用默认值，
  // 否则一次误写的空变量会把额度压到 10，把所有人挡在外面。
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(Math.max(Math.round(value), MIN_LIMIT), MAX_LIMIT);
}

export function resolveRateLimits(env: Record<string, string | undefined>): Record<RateLimitScope, number> {
  const resolved = {} as Record<RateLimitScope, number>;
  for (const scope of RATE_LIMITS) {
    resolved[scope] = clampLimit(env[LIMIT_ENV_KEYS[scope]], DEFAULT_LIMITS[scope]);
  }
  return resolved;
}

/** 固定窗口：把时间轴切成整分钟，避免滑动窗口那套要存请求时间戳的开销。 */
export function windowStartOf(nowMs: number): number {
  return Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
}

/**
 * 计数键。范围必须进键——否则读一篇带图的文章就把查接口的额度吃掉了。
 * 窗口起点也进键，这样过窗即自然重置，不用额外的清理任务。
 */
export function rateLimitKey(scope: RateLimitScope, ip: string, nowMs: number): string {
  return `rl:${scope}:${ip}:${Math.floor(nowMs / WINDOW_MS)}`;
}

export function isOverLimit(count: number, limit: number): boolean {
  return count > limit;
}

/** 429 的响应体：说清楚是哪个预算超了、额度多少，客户端才知道该等多久、改哪里。 */
export function rateLimitPayload(scope: RateLimitScope, limit: number): {
  error: string;
  scope: RateLimitScope;
  limit: number;
} {
  return {
    error: `Rate limit exceeded. Max ${limit} requests per minute for scope "${scope}".`,
    scope,
    limit,
  };
}

// ── 限流器实现 ────────────────────────────────────────────────────────
//
// 放在这个模块而不是 public-api-utils 的原因：
//   · public-api-utils 在模块加载时就建 Supabase admin 客户端，测试里 import 它会因为缺
//     env 直接崩；限流逻辑跟数据库没有半点关系，不该被它拖累。
//   · 这份代码要能被单元测试直接跑（构造 NextRequest 打满额度，断言第 N+1 次是 429），
//     否则「限流到底有没有接线」只能靠生产环境猜。
//
// 两种计数后端，优先 Redis：
//   · Upstash Redis（配了 UPSTASH_REDIS_REST_URL/TOKEN 时）——跨实例、跨冷启动
//   · 进程内 Map——单实例兜底。serverless 下每个实例各记各的，只挡得住「同一个实例被循环打」
// 后端的强弱要如实写在文档里：没配 Redis 时它不是全局限流。

import { NextRequest, NextResponse } from 'next/server';
import { hasScope } from './api-keys';
import { callerBucket, lookupApiKey } from './api-key-verify';

interface RateEntry {
  count: number;
  windowStart: number;
}

const rateMap = new Map<string, RateEntry>();
const rateLimits = resolveRateLimits(process.env);
const MAX_RATE_KEYS = 10_000;
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const RATE_REDIS_TIMEOUT_MS = 1_500;

/** 是否配了 Redis。文档和自检接口据此说明「是全局限流还是单实例兜底」。 */
export function isRateLimitGlobal(): boolean {
  return Boolean(UPSTASH_URL && UPSTASH_TOKEN);
}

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
async function redisRateIncrement(scope: RateLimitScope, ip: string): Promise<number | null> {
  if (!UPSTASH_URL || !UPSTASH_TOKEN) return null;
  try {
    const windowKey = rateLimitKey(scope, ip, Date.now());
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

function rateLimitResponse(scope: RateLimitScope, limit: number): NextResponse {
  return NextResponse.json(rateLimitPayload(scope, limit), {
    status: 429,
    headers: {
      'Retry-After': '60',
      'X-RateLimit-Limit': String(limit),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Scope': scope,
    },
  });
}

function invalidKeyResponse(outcome: 'invalid' | 'rejected'): NextResponse {
  return NextResponse.json(
    {
      error:
        outcome === 'invalid'
          ? 'API Key 格式不对：应为 bhk_<8位前缀>_<32位密钥>。'
          : 'API Key 无效或已吊销。',
      code: outcome === 'invalid' ? 'invalid_key_format' : 'key_rejected',
    },
    { status: 401, headers: { 'Cache-Control': 'no-store' } }
  );
}

function scopeDeniedResponse(label: string): NextResponse {
  return NextResponse.json(
    {
      error: `这把 API Key（${label || '未命名'}）没有 read 权限，不能调用读接口。`,
      code: 'scope_denied',
    },
    { status: 403, headers: { 'Cache-Control': 'no-store' } }
  );
}

/** 某份预算当前是多少次/分钟。给响应头和文档用，保证说的是同一个数。 */
export function rateLimitFor(scope: RateLimitScope): number {
  return rateLimits[scope];
}

/**
 * 超限就返回 429，没超返回 null（调用方继续正常处理）。
 *
 * scope 决定用哪份额度、以及计数记在哪个桶里：
 *   api（默认）—— /api/v1/*、/api/public/* 这些 JSON 接口
 *   feed       —— /feed/* RSS
 *   proxy      —— /api/img-proxy 图片代理
 * 分桶是必须的：共用计数器的话，读一篇带十几张图的文章就能把「查接口」的额度耗光。
 */
export async function checkRateLimit(
  request: NextRequest,
  opts: { scope?: RateLimitScope } = {}
): Promise<NextResponse | null> {
  const scope: RateLimitScope = opts.scope || 'api';
  const ip = getClientIP(request);

  // 带了 key 就按 key 记账并按 key 的额度放行；没带才按 IP。
  // 这一步只对「主动带 key 的请求」查库，匿名流量一次额外查询都没有。
  const lookup = await lookupApiKey(request);
  if (lookup.outcome === 'invalid' || lookup.outcome === 'rejected') {
    return invalidKeyResponse(lookup.outcome);
  }
  if (lookup.outcome === 'unavailable') {
    // fail-open：读接口提额是加分项，不能因为云库抖一下就变成「全站 429/401」。
    // （写接口的方向相反，那边自己会 fail-closed。）
  }
  if (lookup.outcome === 'verified' && !hasScope(lookup.scopes, 'read')) {
    return scopeDeniedResponse(lookup.label);
  }
  const bucket = callerBucket(lookup, ip);
  const limit = bucket.limit ?? rateLimitFor(scope);

  // 跨实例优先走 Redis；读不到（没配/超时/报错）就退回进程内计数。
  // 这里刻意 fail-open 的方向：Redis 挂了是「限流变弱」，不是「全站 503」。
  const redisCount = await redisRateIncrement(scope, bucket.identity);
  if (redisCount !== null) {
    return isOverLimit(redisCount, limit) ? rateLimitResponse(scope, limit) : null;
  }

  const now = Date.now();
  if (rateMap.size > MAX_RATE_KEYS || Math.random() < 0.01) {
    for (const [key, value] of rateMap) {
      if (now - value.windowStart > WINDOW_MS) rateMap.delete(key);
    }
  }
  const key = `${scope}:${bucket.identity}`;
  const entry = rateMap.get(key);

  if (!entry || now - entry.windowStart > WINDOW_MS) {
    rateMap.set(key, { count: 1, windowStart: now });
    return null;
  }

  entry.count++;
  return isOverLimit(entry.count, limit) ? rateLimitResponse(scope, limit) : null;
}
