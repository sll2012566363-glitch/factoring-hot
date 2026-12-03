/**
 * 后台接口的限流。
 *
 * 为什么单独一层而不是在各路由里直接调 checkRateLimit：
 *   · 后台和公开接口的额度口径不一样（后台 60/分钟，其中会花钱的测试接口 5/分钟），
 *     散在四个路由里各写一遍数字，改的时候必然漏一个；
 *   · 顺序有讲究——必须先限流、后鉴权。反过来的话，未登录的暴力请求会先打穿
 *     身份服务（每次都去问云库 /me），限流就白装了。
 *
 * 计数与公开接口共用同一套实现（Upstash Redis + 进程内兜底），
 * 但 scope 分开，互不占用额度。
 */

import type { NextRequest, NextResponse } from 'next/server';
import { checkRateLimit, rateLimitFor, type RateLimitScope } from './rate-limit';

export type AdminRateLimitScope = Extract<RateLimitScope, 'admin' | 'admin-test'>;

/**
 * 超限返回 429（JSON，带 Retry-After），未超返回 null。
 *
 * 用法：路由第一行 `const limited = await adminRateLimit(request); if (limited) return limited;`
 */
export async function adminRateLimit(
  request: NextRequest,
  scope: AdminRateLimitScope = 'admin'
): Promise<NextResponse | null> {
  return checkRateLimit(request, { scope });
}

/** 某份后台预算的额度，给错误提示与自检用，保证说的是同一个数。 */
export function adminRateLimitFor(scope: AdminRateLimitScope): number {
  return rateLimitFor(scope);
}
