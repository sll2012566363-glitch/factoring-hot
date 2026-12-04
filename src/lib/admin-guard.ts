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

/**
 * 服务端自调用云库时，要把浏览器的请求上下文一起带上。
 *
 * 实测（2026-12-04）：同一时刻浏览器还在正常读写云库（profiles.last_seen_at
 * 每分钟都在刷新），把同一张票交给服务端去问却回 `invalid_grant`，
 * 措辞是「issued for another **client**」。SDK 的请求形状与这里逐字相同
 * （`x-wb-webapp-access-key` + `Authorization: Bearer`），那么差别只剩上下文：
 * 浏览器带着分享码 cookie 和 Origin，服务端自调用两样都没有。
 * 所以原样转发这两样，让云库认得出「这是同一个客户端」。
 */
type CallContext = { cookie: string | null; origin: string | null; shareCode: string | null };

function cloudHeaders(token: string, context: CallContext): HeadersInit {
  const headers: Record<string, string> = {
    'x-wb-webapp-access-key': cloudConfig.publishableKey,
    authorization: `Bearer ${token}`,
  };
  if (context.cookie) headers.cookie = context.cookie;
  if (context.origin) headers.origin = context.origin;
  // 网关给每个请求都打上 x-wb-share-code，云库很可能就拿它认「这是哪个部署
  // （哪个 client）」。服务端自调用不带这个头，票就会被判成
  // 「issued for another client」——正是我们看到的那句话。
  if (context.shareCode) headers['x-wb-share-code'] = context.shareCode;
  return headers;
}

async function whoami(token: string, context: CallContext): Promise<Response> {
  return fetch(`${cloudConfig.endpoint}/.cloud/database/rest/rpc/whoami`, {
    method: 'POST',
    headers: { ...cloudHeaders(token, context), 'content-type': 'application/json' },
    body: '{}',
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

/**
 * 兜底问法：直接读 profiles，让 RLS 自己限定可见范围。
 *
 * SELECT 策略是 `user_id = current_uid() OR is_admin()`，因此：
 *   · 只返回 1 行 → 那行就是调用者本人（管理员也只有在自己那行时才可能只有 1 行）；
 *   · 返回多行   → 只可能是管理员（非管理员看不到别人的行），但这几行里
 *                  分不清哪一行是本人，所以只当作「是管理员」的证据，不取 userId。
 *
 * 只在 whoami 不可用时才走这条路，正常情况下它给出的答案更干净。
 */
async function listProfiles(token: string, context: CallContext): Promise<Response> {
  return fetch(
    `${cloudConfig.endpoint}/.cloud/database/rest/profiles?select=user_id,role,status`,
    {
      headers: cloudHeaders(token, context),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }
  );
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

type Attempt = {
  /** 日志里认得出的名字 */
  name: string;
  /** 最后一次的 HTTP 状态码：0=网络异常，-1=返回了非 JSON */
  httpStatus: number;
  outcome:
    | { kind: 'ok'; userId: string; role: string; status: string }
    | { kind: 'rejected'; body: unknown }
    | { kind: 'unavailable'; status: number };
};

/** 失败时给人看的一行诊断：哪个问法、什么状态码。 */
function describeAttempts(attempts: Attempt[]): string {
  return attempts.map((item) => `${item.name}=${item.httpStatus}`).join(' ');
}

async function attempt(
  name: string,
  call: () => Promise<Response>,
  pick: (rows: WhoAmIRow[]) => Attempt['outcome'],
): Promise<Attempt> {
  try {
    const res = await call();
    if (!res.ok) {
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('application/json')) {
        // 站点发布链接失效时网关会先回一张 HTML 的「链接不完整」页，
        // 那不是 token 过期，别误导管理员去反复重登。
        return { name, httpStatus: res.status, outcome: { kind: 'unavailable', status: 502 } };
      }
      const body = await res.json().catch(() => null);
      if (res.status === 401 || res.status === 403) {
        return { name, httpStatus: res.status, outcome: { kind: 'rejected', body } };
      }
      return { name, httpStatus: res.status, outcome: { kind: 'unavailable', status: res.status } };
    }
    const rows = (await res.json().catch(() => null)) as WhoAmIRow[] | null;
    return { name, httpStatus: res.status, outcome: pick(Array.isArray(rows) ? rows : []) };
  } catch {
    return { name, httpStatus: 0, outcome: { kind: 'unavailable', status: 0 } };
  }
}

const pickSelfRow = (rows: WhoAmIRow[]): Attempt['outcome'] => {
  const row = rows[0];
  if (!row) return { kind: 'ok', userId: '', role: '', status: '' }; // 空结果 = 票有效但没有档案
  return { kind: 'ok', userId: row.user_id, role: row.role, status: row.status };
};

/** 只接受「只返回一行」的兜底：多行时分不清哪行是本人，宁可判失败也不猜。 */
const pickOnlyIfSingle = (rows: WhoAmIRow[]): Attempt['outcome'] => {
  if (rows.length !== 1) return { kind: 'rejected', body: { reason: `profiles 返回 ${rows.length} 行，无法确定本人` } };
  return pickSelfRow(rows);
};

/** 从进来的请求里取出云库需要的浏览器上下文。 */
function contextFrom(request: NextRequest): CallContext {
  return {
    cookie: request.headers.get('cookie'),
    origin: request.headers.get('origin') ?? cloudConfig.endpoint,
    shareCode: request.headers.get('x-wb-share-code'),
  };
}

/**
 * 服务端代调用云库（REST 或 RPC 通用）。
 *
 * **所有需要「以调用者身份」访问云库的服务端代码都应该走这里**，不要自己拼
 * 请求头。踩过的坑：`ai-models/test` 曾自己从 `authorization` 里取票，
 * 而那个头被云网关换成它自己的内部凭证，于是取密钥永远 401，
 * 界面却显示「请确认该模型仍然存在」——把人往错误方向带。
 */
export async function callCloud(
  request: NextRequest,
  path: string,
  init: { method?: string; body?: string; timeoutMs?: number } = {},
): Promise<Response> {
  const token = readToken(request);
  const headers: Record<string, string> = {
    ...(cloudHeaders(token, contextFrom(request)) as Record<string, string>),
  };
  if (init.body) headers['content-type'] = 'application/json';

  return fetch(`${cloudConfig.endpoint}${path}`, {
    method: init.method ?? 'GET',
    headers,
    body: init.body,
    cache: 'no-store',
    signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
  });
}

export async function requireCloudAdmin(request: NextRequest): Promise<AdminGuardResult> {
  const token = readToken(request);
  if (!token) return deny(401, 'unauthenticated', '需要登录后访问');

  // 原样转发浏览器的上下文，这是让云库认得出「同一个客户端」的关键（见上方说明）。
  const context = contextFrom(request);
  const contextOnly: CallContext = { cookie: null, origin: null, shareCode: null };

  // 顺序试探，主力那条通常一次就成；只有它被拒才继续往下问，
  // 免得每次后台操作都打四枪云库。
  const plans: Array<() => Promise<Attempt>> = [
    () => attempt('whoami+ctx', () => whoami(token, context), pickSelfRow),
    () => attempt('whoami', () => whoami(token, contextOnly), pickSelfRow),
    () => attempt('profiles+ctx', () => listProfiles(token, context), pickOnlyIfSingle),
    () => attempt('profiles', () => listProfiles(token, contextOnly), pickOnlyIfSingle),
  ];

  const attempts: Attempt[] = [];
  for (const plan of plans) {
    const result = await plan();
    attempts.push(result);
    if (result.outcome.kind === 'ok') break;
    // 上游故障（超时/5xx/HTML）就没必要再换问法了，换也是同一个故障。
    if (result.outcome.kind === 'unavailable') break;
  }

  const succeeded = attempts.find((item) => item.outcome.kind === 'ok');
  if (succeeded && succeeded.outcome.kind === 'ok') {
    const { userId, role, status } = succeeded.outcome;
    // 主力策略之外的任何一条成功都值得记一笔：说明云库那边的行为变了。
    if (succeeded.name !== 'whoami+ctx') {
      console.warn(`[admin-guard] whoami+ctx 未通过，改由 ${succeeded.name} 确认身份`);
    }
    if (!userId) {
      // 票有效但库里没有这一行：要么 ensure_profile 没跑成功，要么是游客会话。
      // 让人去「重新登录」是没用的，得说清是缺档案。
      return deny(
        403,
        'no_profile',
        '登录有效，但账号档案还没建立。请刷新页面让它自动创建；仍不行请联系站点负责人。'
      );
    }
    if (role !== 'admin' || status !== 'active') {
      return deny(403, 'not_admin', '当前账号没有管理员权限');
    }
    return { ok: true, userId };
  }

  const unavailable = attempts.find((item) => item.outcome.kind === 'unavailable');
  if (unavailable && unavailable.outcome.kind === 'unavailable') {
    console.warn(`[admin-guard] 身份服务异常（${unavailable.name}）：${unavailable.outcome.status}`);
    return deny(502, 'identity_unavailable', '暂时无法确认登录身份，请稍后重试');
  }

  // 所有问法都被云库拒了 —— 那就是这张票真的不认。
  const rejected = attempts.find((item) => item.outcome.kind === 'rejected');
  const described = describeAuthFailure(rejected?.outcome.kind === 'rejected' ? rejected.outcome.body : null);
  console.warn(`[admin-guard] 身份校验被拒：${described.code}（${describeAttempts(attempts)}）`);
  // 把诊断串附在提示末尾：这段只在四条路全被拒时出现，是排查的唯一线索，
  // 界面上不难看，但一眼能看出是「票被拒」还是「某个问法崩了」。
  return deny(401, described.code, `${described.message}［诊断：${describeAttempts(attempts)}］`);
}
