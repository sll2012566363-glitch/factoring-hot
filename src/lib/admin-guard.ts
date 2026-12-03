import type { NextRequest } from 'next/server';
import { cloudConfig } from '@/lib/cloud-config';

/**
 * 服务端管理员校验。
 *
 * 站点有两套数据库，身份与数据是分开的：谁是谁（profiles / role）在 WorkBuddy 云库，
 * AI 记账（ai_calls）在内容库 Supabase。云库的 RLS 函数 is_admin() 无法跨库调用，
 * 所以「内容库里的数据只有管理员能看」这件事，只能在服务端路由里自己判。
 *
 * 判法不能信浏览器传来的 user_id —— 那是可以随便填的。只认调用者自己的 access token：
 *   1. 拿 token 问云库「你是谁」（/v1/user/me），得到 sub；
 *   2. 再用同一个 token 读 profiles 里这一行（RLS 只放行本人），要求 role=admin 且 status=active。
 * 两步都在服务端完成，响应里不出现任何 token。
 */

const REQUEST_TIMEOUT_MS = 8000;

export type AdminGuardResult =
  | { ok: true; userId: string }
  | { ok: false; status: number; code: string; message: string };

function deny(status: number, code: string, message: string): AdminGuardResult {
  return { ok: false, status, code, message };
}

function readBearer(request: NextRequest): string {
  const header = request.headers.get('authorization') || '';
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

async function cloudGet(path: string, token: string): Promise<Response> {
  return fetch(`${cloudConfig.endpoint}${path}`, {
    headers: {
      'x-wb-webapp-access-key': cloudConfig.publishableKey,
      authorization: `Bearer ${token}`,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/** CloudUser 的 id 在 sub 字段，SDK 的 parseUser 认的也是 sub / uid。 */
function readUserId(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const raw = payload as Record<string, unknown>;
  if (raw.is_anonymous === true) return '';
  for (const key of ['sub', 'uid', 'id', 'user_id']) {
    const value = raw[key];
    if (typeof value === 'string' && value) return value;
  }
  return '';
}

type ProfileRow = { user_id: string; role: string; status: string };

export async function requireCloudAdmin(request: NextRequest): Promise<AdminGuardResult> {
  const token = readBearer(request);
  if (!token) return deny(401, 'unauthenticated', '需要登录后访问');

  let userId = '';
  try {
    const me = await cloudGet('/.cloud/auth/v1/user/me', token);
    if (!me.ok) {
      // 区分「真的没登录」和「网关/平台故障」：
      // 站点发布链接失效时，云网关会先返回一张 HTML 的「链接不完整」页（403），
      // 那不是 token 过期。若照旧报「登录状态已失效」，管理员会被误导去反复重登，
      // 而真正的原因是应用本身没在线——所以先看响应类型，HTML 一律按上游故障处理。
      const contentType = (me.headers.get('content-type') || '').toLowerCase();
      const isJson = contentType.includes('application/json');
      if (!isJson) {
        return deny(502, 'identity_unavailable', '身份服务暂时不可用（网关返回了非 JSON 响应），请稍后重试');
      }
      // 401 说明 token 过期或无效；其余状态是上游故障，不该冒充成「无权限」。
      if (me.status === 401 || me.status === 403) {
        return deny(401, 'unauthenticated', '登录状态已失效，请重新登录');
      }
      return deny(502, 'identity_unavailable', '暂时无法确认登录身份，请稍后重试');
    }
    userId = readUserId(await me.json().catch(() => null));
  } catch {
    return deny(502, 'identity_unavailable', '暂时无法确认登录身份，请稍后重试');
  }

  if (!userId) return deny(401, 'unauthenticated', '登录状态已失效，请重新登录');

  try {
    // RLS 只放行本人这一行，等价于服务端的「以本人身份自读」，不构成越权面。
    const res = await cloudGet(
      `/.cloud/database/rest/profiles?select=user_id,role,status&user_id=eq.${encodeURIComponent(userId)}`,
      token
    );
    if (!res.ok) return deny(502, 'profile_unavailable', '暂时无法读取账号资料，请稍后重试');
    const rows = (await res.json().catch(() => null)) as ProfileRow[] | null;
    const profile = Array.isArray(rows) ? rows[0] : null;
    if (!profile) return deny(403, 'no_profile', '账号资料尚未建立，请重新登录后再试');
    if (profile.role !== 'admin' || profile.status !== 'active') {
      return deny(403, 'not_admin', '当前账号没有管理员权限');
    }
  } catch {
    return deny(502, 'profile_unavailable', '暂时无法读取账号资料，请稍后重试');
  }

  return { ok: true, userId };
}
