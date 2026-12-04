import { cloud } from '@/lib/cloud';

/**
 * 后台接口的统一请求入口。
 *
 * 为什么必须走这里，而不是把 `session.accessToken` 直接塞进 Authorization：
 *
 * 云 SDK 的会话是**会轮换**的——每次续期（`TOKEN_REFRESHED`）都会签发新
 * access token 并让旧的立即失效。浏览器里其它云库调用（浏览、点赞、ensure_profile）
 * 都走 `cloud.auth.getAccessToken()`，每次现取，所以永远是最新的一份；
 * 而 React 里缓存下来的那串快照，一旦 SDK 在后台续过期就已经是废票。
 *
 * 于是出现过这种情况：账号明明活着（`last_seen_at` 一直在更新），后台的
 * AI 运营 / 信源健康却齐刷刷回「登录状态已失效」——因为它们在用废票。
 *
 * 两条规矩：
 *   1. 每次请求现取 token（`getAccessToken()` 内部幂等、必要时先续期）；
 *   2. 万一还是 401，强制续期一次再重试一次。刷新页面能解决的问题，
 *      不该让用户手动去刷。
 */

export type AdminRequestResult =
  | { ok: true; response: Response }
  | { ok: false; status: number; message: string };

async function liveToken(): Promise<string | null> {
  try {
    const token = await cloud.auth.getAccessToken();
    return token || null;
  } catch {
    return null;
  }
}

/** 强制续期一次，拿回新 token；失败返回 null（网络问题不该抛给调用方）。 */
async function forceRefreshToken(): Promise<string | null> {
  try {
    const result = await cloud.auth.refreshSession();
    const token = result?.data?.accessToken;
    if (token) return token;
  } catch {
    // 落到下面的再取一次
  }
  return liveToken();
}

function withAuth(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  // 真正的通道：云网关会把 Authorization 整个换成它自己的内部凭证，
  // 只有自定义头能原样到达服务端（见 lib/admin-guard.ts 顶部实测说明）。
  headers.set('x-admin-token', token);
  // 照样发一份标准 Authorization：本地开发不经网关时，服务端兜底认它。
  headers.set('authorization', `Bearer ${token}`);
  return { ...init, headers, cache: 'no-store' };
}

/**
 * 发一个需要管理员身份的站内请求。
 *
 * 返回 `{ ok: true, response }` 时调用方自己判 response.ok 并把 body 读成 JSON；
 * 返回 `{ ok: false }` 时 message 已经是能直接展示给用户的中文。
 */
export async function adminRequest(
  path: string,
  init?: RequestInit,
): Promise<AdminRequestResult> {
  const token = await liveToken();
  if (!token) {
    return {
      ok: false,
      status: 401,
      message: '还没有拿到访问凭证：如果刚登录完，请稍等一秒再试；否则请重新登录。',
    };
  }

  let response: Response;
  try {
    response = await fetch(path, withAuth(init, token));
  } catch {
    return { ok: false, status: 0, message: '网络异常，请求没有发出去' };
  }

  // 只有 401 才值得换票重试：403 是权限不够（换票也没用），5xx 是上游故障。
  if (response.status !== 401) return { ok: true, response };

  const refreshed = await forceRefreshToken();
  if (!refreshed || refreshed === token) return { ok: true, response };

  try {
    response = await fetch(path, withAuth(init, refreshed));
  } catch {
    return { ok: false, status: 0, message: '网络异常，请求没有发出去' };
  }
  return { ok: true, response };
}

/** 把非 2xx 的响应体解成一句人话，解不出就用状态码兜底。 */
export async function readAdminError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as
    | { error?: string; message?: string; code?: string }
    | null;
  return body?.error || body?.message || `请求失败（HTTP ${response.status}）`;
}
