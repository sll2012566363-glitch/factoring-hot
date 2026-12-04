import type { NextRequest } from 'next/server';
import { cloudConfig } from '@/lib/cloud-config';

/**
 * 服务端管理员校验。
 *
 * 站点有两套数据库，身份与数据是分开的：谁是谁（profiles / role）在 WorkBuddy 云库，
 * 内容与管线在 Supabase。云库的 RLS 函数 is_admin() 无法跨库调用，所以
 * 「内容库里的数据只有管理员能看」这件事，只能在服务端路由里自己判。
 *
 * 判法不能信浏览器传来的 user_id —— 那是可以随便填的。只认调用者自己的 access token。
 *
 * ── 为什么不直接问 /auth/v1/user/me ───────────────────────────────────────
 *
 * 这条路上踩过两个坑，都指向同一个结论：别自己拼 user id。
 *
 * 1. `/user/me` 返回的是 **TCB 原始 user 对象**，`sub` 是上游 uid；
 *    而库里的 `profiles.user_id` 写的是 `public.current_uid()`（即 `auth.uid()`，
 *    形如 `wb:xxxx` 的带前缀 id）。两者形态不一致时，按 sub 去查 profiles
 *    必然查不到本人，报出来的却是「账号资料尚未建立 / 登录失效」，
 *    真正的原因完全看不出来。
 * 2. 云库的 access token 会被 SDK 在后台续期轮换，旧票当场失效。
 *
 * 所以改成一个 `whoami()` 函数（SECURITY DEFINER，只读 `auth.uid()`，不接受任何参数）：
 * 让库自己回答「这个 token 是谁、什么角色」。id 天然与 profiles 同源，
 * 不存在格式对不上的可能；token 无效时 PostgREST 直接 401，也顺带完成了验票。
 */

const REQUEST_TIMEOUT_MS = 8000;

export type AdminGuardResult =
  | { ok: true; userId: string }
  | { ok: false; status: number; code: string; message: string };

function deny(status: number, code: string, message: string): AdminGuardResult {
  return { ok: false, status, code, message };
}

/**
 * 取调用方带过来的 access token。
 *
 * ⚠️ 这里有个踩了很久的坑：**云网关会无条件替换 `Authorization` 头**。
 * 实测（2026-12-04）：客户端发什么都一样，到服务端时 `authorization` 永远
 * 是网关自己的 47 字符内部凭证。于是门禁一直在拿网关的票去问「你是谁」，
 * 云库回 `invalid_grant`，前端就永远看到「登录状态已失效」——而浏览器里
 * 其它云库调用（浏览、点赞、ensure_profile）都走 SDK 直连云库，不经过这一层，
 * 所以看起来「账号明明是好的」，极难定位。
 *
 * 因此约定：调用方把 token 放在自定义头 `x-admin-token` 里（实测可原样穿透）。
 * `Authorization` 只在本地开发（不经网关）时作为兜底，且要求它看起来像 JWT——
 * 否则会把网关那串内部凭证当成用户票，又回到同一个坑里。
 */
function readToken(request: NextRequest): string {
  const custom = (request.headers.get('x-admin-token') || '').trim();
  if (custom) return custom;

  const header = request.headers.get('authorization') || '';
  const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  return bearer.split('.').length === 3 ? bearer : '';
}

type WhoAmIRow = { user_id: string; role: string; status: string };

async function whoami(token: string): Promise<Response> {
  return fetch(`${cloudConfig.endpoint}/.cloud/database/rest/rpc/whoami`, {
    method: 'POST',
    headers: {
      'x-wb-webapp-access-key': cloudConfig.publishableKey,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: '{}',
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * 从失败响应里判断原因。
 *
 * 云库对「票过期」回 invalid_grant（措辞 `the session is invalid, expired or
 * issued for another client`），完全没带票才回 `authorization not found`。
 * 两者对人的处置不同：前者刷新页面就会被 SDK 换新票，后者是没登录。
 * 混成一句「请重新登录」只会让人反复重登——这个坑已经踩过一次。
 */
function describeAuthFailure(body: unknown): { code: string; message: string } {
  const text = JSON.stringify(body ?? '');
  if (text.includes('invalid_grant') || text.includes('invalid, expired')) {
    return {
      code: 'token_stale',
      message: '登录凭证已过期（云库在后台续期后旧票会失效）。刷新一次页面即可自动换新票，不必重新登录。',
    };
  }
  if (text.includes('authorization not found')) {
    return { code: 'unauthenticated', message: '还没有登录，请先登录管理员账号' };
  }
  return { code: 'unauthenticated', message: '登录状态已失效，请重新登录' };
}

export async function requireCloudAdmin(request: NextRequest): Promise<AdminGuardResult> {
  const token = readToken(request);
  if (!token) return deny(401, 'unauthenticated', '需要登录后访问');

  let rows: WhoAmIRow[] | null = null;
  try {
    const res = await whoami(token);
    if (!res.ok) {
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        // 站点发布链接失效时网关会先回一张 HTML 的「链接不完整」页，
        // 那不是 token 过期，别误导管理员去反复重登。
        return deny(502, 'identity_unavailable', '身份服务暂时不可用（网关返回了非 JSON 响应），请稍后重试');
      }
      const body = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) {
        const described = describeAuthFailure(body);
        console.warn(`[admin-guard] 身份校验被拒：HTTP ${res.status} ${described.code}`);
        return deny(401, described.code, described.message);
      }
      if (res.status === 404) {
        // whoami 还没建出来（老部署）：说明是发布版本与库不一致，不是用户的问题。
        console.error('[admin-guard] whoami() 不存在，云库缺少该函数');
        return deny(503, 'guard_not_ready', '后台校验函数尚未部署完成，请稍后再试或联系站点负责人');
      }
      console.warn(`[admin-guard] whoami 异常：HTTP ${res.status}`);
      return deny(502, 'identity_unavailable', '暂时无法确认登录身份，请稍后重试');
    }
    rows = (await res.json().catch(() => null)) as WhoAmIRow[] | null;
  } catch {
    return deny(502, 'identity_unavailable', '暂时无法确认登录身份，请稍后重试');
  }

  const profile = Array.isArray(rows) ? rows[0] : null;
  if (!profile) {
    // 票有效但库里没有这一行：要么还没建档案（ensure_profile 没跑成功），
    // 要么是游客会话。让用户去「重新登录」是没用的，得说清是缺档案。
    return deny(
      403,
      'no_profile',
      '登录有效，但账号档案还没建立。请刷新页面让它自动创建；仍不行请联系站点负责人。'
    );
  }
  if (profile.role !== 'admin' || profile.status !== 'active') {
    return deny(403, 'not_admin', '当前账号没有管理员权限');
  }

  return { ok: true, userId: profile.user_id };
}
