import { describeAdminError } from '@/lib/admin-errors';
import { adminRequest } from '@/lib/admin-fetch';
import { cloud } from '@/lib/cloud';
import { describeInviteError } from '@/lib/invite-messages';
import type { AiModelRow } from '@/lib/ai-models';
export { describeInviteError } from '@/lib/invite-messages';
import type {
  AdminActivity,
  AdminOverview,
  AdminTopArticle,
  AdminUser,
  ArticleFavoriteRow,
  ArticleLikeRow,
  ArticleViewRow,
  AuditLogRow,
  CreatedInvite,
  Invite,
  Profile,
  UserRole,
  UserStatus,
} from '@/lib/cloud';

type SessionLike = {
  user: {
    id: string;
    name?: string;
    email?: string;
    phone?: string;
  };
};

function unwrapProfile(data: unknown): Profile | null {
  if (!data) return null;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object' || !('user_id' in row)) return null;
  return row as Profile;
}

/** 登录后建档：首位登录者自动成为管理员，其余为普通用户。 */
export async function ensureProfile(session: SessionLike): Promise<Profile | null> {
  const { data, error } = await cloud.database.rpc('ensure_profile', {
    p_name: session.user.name || '',
    p_email: session.user.email || '',
    p_phone: session.user.phone || '',
  });
  if (error) {
    console.error('ensure_profile failed:', error);
    return null;
  }
  return unwrapProfile(data);
}

/** 只读当前用户的档案（RLS 保证只能读到自己的）。 */
export async function loadMyProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await cloud.database
    .from('profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) {
    console.error('load profile failed:', error);
    return null;
  }
  return (data as Profile | null) ?? null;
}

export async function updateMyProfile(name: string, org: string): Promise<Profile | null> {
  const { data, error } = await cloud.database.rpc('update_my_profile', {
    p_name: name,
    p_org: org,
  });
  if (error) {
    console.error('update profile failed:', error);
    return null;
  }
  return unwrapProfile(data);
}

// ── 收藏（与点赞分开：点赞=认同，收藏=待读/备用） ──

export async function fetchMyFavorites(userId: string, limit = 50): Promise<ArticleFavoriteRow[]> {
  const { data, error } = await cloud.database
    .from('article_favorites')
    .select('*')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data as ArticleFavoriteRow[]) || [];
}

export async function isFavorited(articleId: string, userId: string): Promise<boolean> {
  const { data, error } = await cloud.database
    .from('article_favorites')
    .select('id')
    .eq('owner_id', userId)
    .eq('article_id', articleId)
    .maybeSingle();
  return !error && Boolean(data);
}

export async function addFavorite(articleId: string, articleTitle: string): Promise<boolean> {
  const { error } = await cloud.database.from('article_favorites').insert({
    article_id: articleId,
    article_title: articleTitle,
  });
  // 23505 = 已经收藏过，按成功处理（重复点击不该报错）
  if (error && error.code !== '23505') {
    console.error('favorite failed:', error);
    return false;
  }
  return true;
}

export async function removeFavorite(articleId: string, userId: string): Promise<boolean> {
  const { error } = await cloud.database
    .from('article_favorites')
    .delete()
    .eq('owner_id', userId)
    .eq('article_id', articleId);
  if (error) {
    console.error('unfavorite failed:', error);
    return false;
  }
  return true;
}

// ── 登录痕迹 ──

/** 与库函数 record_login 的入参白名单一致，写错会被改名成 other */
export type LoginMethod = 'phone' | 'email' | 'wechat' | 'workbuddy' | 'other';

export const LOGIN_METHOD_LABELS: Record<string, string> = {
  phone: '手机号验证码',
  email: '邮箱验证码',
  wechat: '微信扫码',
  workbuddy: 'WorkBuddy 账号',
  other: '其他方式',
  unknown: '未知方式',
};

/**
 * 记一次真实登录。
 *
 * 为什么不在 ensureProfile 里做：ensureProfile 每次页面加载都会调，
 * 记下来的是「最近访问」而不是「最近登录」。这里只在 SDK 报 SIGNED_IN 时调一次。
 */
export async function recordLogin(method: LoginMethod): Promise<void> {
  const { error } = await cloud.database.rpc('record_login', { p_method: method });
  // 记账失败不影响登录本身，静默即可
  if (error) console.warn('record_login failed:', error.message);
}

export type LoginHistoryRow = {
  created_at: string;
  action: string;
  method: string;
};

/** 本人的登录历史（函数内部只查 actor_id = 自己，管理员也看不到别人的） */
export async function fetchMyLoginHistory(limit = 8): Promise<LoginHistoryRow[]> {
  const { data, error } = await cloud.database.rpc('my_login_history', { p_limit: limit });
  if (error) {
    console.error('my_login_history failed:', error);
    return [];
  }
  return (data as LoginHistoryRow[]) || [];
}

// 必须显式按 owner_id 过滤：RLS 对管理员是放开的（能看全站），
// 只靠策略会让管理员在自己的"我的点赞/阅读记录"里看到全部用户的数据。
export async function fetchMyLikes(userId: string, limit = 20): Promise<ArticleLikeRow[]> {
  const { data, error } = await cloud.database
    .from('article_likes')
    .select('*')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data as ArticleLikeRow[]) || [];
}

export async function fetchMyViews(userId: string, limit = 30): Promise<ArticleViewRow[]> {
  const { data, error } = await cloud.database
    .from('article_views')
    .select('*')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) return [];
  return (data as ArticleViewRow[]) || [];
}

export async function isLiked(articleId: string, userId: string): Promise<boolean> {
  const { data, error } = await cloud.database
    .from('article_likes')
    .select('id')
    .eq('owner_id', userId)
    .eq('article_id', articleId)
    .maybeSingle();
  return !error && Boolean(data);
}

export async function addLike(articleId: string, articleTitle: string): Promise<boolean> {
  const { error } = await cloud.database.from('article_likes').insert({
    article_id: articleId,
    article_title: articleTitle,
  });
  if (error && error.code !== '23505') {
    console.error('like failed:', error);
    return false;
  }
  return true;
}

export async function removeLike(articleId: string, userId: string): Promise<boolean> {
  const { error } = await cloud.database
    .from('article_likes')
    .delete()
    .eq('owner_id', userId)
    .eq('article_id', articleId);
  if (error) {
    console.error('unlike failed:', error);
    return false;
  }
  return true;
}

// ── 管理员接口：服务端函数内部再次校验 is_admin()，前端隐藏只是体验层 ──

export async function fetchAdminOverview(): Promise<AdminOverview | null> {
  const { data, error } = await cloud.database.rpc('admin_overview');
  if (error) {
    console.error('admin_overview failed:', error);
    return null;
  }
  const row = Array.isArray(data) ? data[0] : data;
  return (row as AdminOverview) ?? null;
}

export async function fetchAdminTopArticles(days = 7, limit = 10): Promise<AdminTopArticle[]> {
  const { data, error } = await cloud.database.rpc('admin_top_articles', {
    p_days: days,
    p_limit: limit,
  });
  if (error) return [];
  return (data as AdminTopArticle[]) || [];
}

export async function fetchAdminActivity(limit = 20): Promise<AdminActivity[]> {
  const { data, error } = await cloud.database.rpc('admin_recent_activity', {
    p_limit: limit,
  });
  if (error) return [];
  return (data as AdminActivity[]) || [];
}

/**
 * 用户列表分页。
 *
 * 平台自带的 admin_users() 无参数、全量返回，每行还带两个 count 子查询；
 * 用户一多就是「拉全表 + N 次子查询」。这里走自己建的 admin_users_page()，
 * 服务端分页 + count(*) OVER() 一次带回总数，不用再单独发一次 count 查询。
 *
 * 排序由数据库定：last_seen_at DESC NULLS LAST, user_id。
 * user_id 是必要的第二排序键——只按 last_seen_at 排，同一时刻的几行在翻页时
 * 顺序可能变，会出现某一行重复出现、另一行永远翻不到。
 */
export type AdminUserPage = { rows: AdminUser[]; total: number };

type AdminUserPageRow = AdminUser & { total_count: number | string };

export async function fetchAdminUsersPage(opts: {
  limit?: number;
  offset?: number;
  search?: string;
} = {}): Promise<AdminUserPage> {
  const { data, error } = await cloud.database.rpc('admin_users_page', {
    p_limit: opts.limit ?? 25,
    p_offset: opts.offset ?? 0,
    p_search: opts.search?.trim() || null,
  });
  if (error) {
    console.error('admin_users_page failed:', error);
    return { rows: [], total: 0 };
  }
  const rows = (data as AdminUserPageRow[]) || [];
  // count(*) OVER() 在空结果集里没有行可挂，所以总数从第一行取；没有行就是 0
  const rawTotal = rows[0]?.total_count;
  const total = typeof rawTotal === 'string' ? Number(rawTotal) : rawTotal ?? 0;
  return {
    rows: rows.map(({ total_count: _ignored, ...rest }) => rest as AdminUser),
    total: Number.isFinite(total) ? total : 0,
  };
}

export async function setUserRole(userId: string, role: UserRole): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_role', {
    p_user_id: userId,
    p_role: role,
  });
  return error ? describeAdminError(error.message) : null;
}

export async function setUserStatus(userId: string, status: UserStatus): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_status', {
    p_user_id: userId,
    p_status: status,
  });
  return error ? describeAdminError(error.message) : null;
}

/** 审计日志：函数内部校验 is_admin()，非管理员会直接拿到 forbidden。 */
export async function fetchAdminAuditLogs(limit = 60): Promise<AuditLogRow[]> {
  const { data, error } = await cloud.database.rpc('admin_audit_logs', { p_limit: limit });
  if (error) {
    console.error('admin_audit_logs failed:', error);
    return [];
  }
  return (data as AuditLogRow[]) || [];
}

/**
 * 注销账号：删除本人资料、点赞与阅读记录（数据库里是一个 SECURITY DEFINER 函数，
 * 只能删自己的，且会挡住「最后一个管理员」）。
 */
export async function deleteMyAccount(): Promise<string | null> {
  const { error } = await cloud.database.rpc('delete_my_account');
  if (!error) return null;
  return describeAdminError(error.message);
}

// ── AI 调用开关（存在云库，管线在 GitHub Actions 里直接读） ──

export type AiControlRow = {
  purpose: string;
  enabled: boolean;
  updated_at: string;
  note: string | null;
};

export async function fetchAiControlRows(): Promise<AiControlRow[]> {
  const { data, error } = await cloud.database
    .from('ai_controls')
    .select('purpose,enabled,updated_at,note');
  if (error) {
    console.error('ai_controls read failed:', error);
    return [];
  }
  return (data as AiControlRow[]) || [];
}

export async function setAiControl(purpose: string, enabled: boolean): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_ai_control', {
    p_purpose: purpose,
    p_enabled: enabled,
  });
  if (!error) return null;
  return describeAdminError(error.message);
}

// ── 用户反馈（后台处理入口） ──
// feedback 表本身没有 SELECT 策略，客户端读不到；读取走 admin_feedbacks()，
// 里面用 is_admin() 把门，非管理员得到 forbidden。

export type FeedbackRow = {
  id: number;
  created_at: string;
  category: string;
  content: string;
  page_url: string | null;
  contact: string | null;
  status: string;
  handled_at: string | null;
  admin_note: string | null;
};

export async function fetchAdminFeedbacks(limit = 60, status?: string): Promise<FeedbackRow[]> {
  const { data, error } = await cloud.database.rpc('admin_feedbacks', {
    p_limit: limit,
    p_status: status ?? null,
  });
  if (error) {
    console.error('admin_feedbacks failed:', error);
    return [];
  }
  return (data as FeedbackRow[]) || [];
}

export async function setFeedbackStatus(
  id: number,
  status: 'open' | 'handled' | 'ignored',
  note?: string
): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_feedback_status', {
    p_id: id,
    p_status: status,
    p_note: note ?? null,
  });
  if (!error) return null;
  return describeAdminError(error.message);
}

// ── 唯一管理员的恢复通道 ──
// 只有「一个在职管理员都没有」时才放行；还有管理员时一律拒绝（admin_exists）。
// 所以它平时是个死门，只在真锁死的那天开门。

/**
 * 站点没有在职管理员时，把当前账号补成管理员（灾难恢复）。
 *
 * 必须带恢复码：这个函数原先没有任何校验，等于「管理员一被误停用，
 * 任何登录者点一下就拿到超管」。恢复码由管理员在后台设定（set_recovery_code），
 * 库里只存 md5；从未设过就一律拒绝（安全默认），此时只能由部署方在数据库侧处理。
 */
export async function claimAdminWhenOrphaned(recoveryCode: string): Promise<string | null> {
  const { error } = await cloud.database.rpc('claim_admin_when_orphaned', {
    p_recovery_code: recoveryCode,
  });
  return error ? describeInviteError(error.message) : null;
}

// ── API Key 管理 ──
// 列表与吊销走云库 RPC（函数内 is_admin() 把门，用的是当前登录态）；
// 签发走服务端路由：明文只在那一刻出现一次，之后库里只有 sha256。

export type ApiKeyRow = {
  id: number;
  label: string;
  key_prefix: string;
  scopes: string[];
  rate_limit: number | null;
  status: string;
  note: string | null;
  created_at: string;
  last_used_at: string | null;
  call_count: number;
  revoked_at: string | null;
};

export async function fetchApiKeys(): Promise<ApiKeyRow[]> {
  const { data, error } = await cloud.database.rpc('admin_api_keys', { p_limit: 100 });
  if (error) {
    console.error('admin_api_keys failed:', error);
    return [];
  }
  return (data as ApiKeyRow[]) || [];
}

export async function revokeApiKey(id: number): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_revoke_api_key', { p_id: id });
  if (!error) return null;
  return describeAdminError(error.message);
}

export type CreatedApiKey = { id: number; key: string; label: string };

export async function createApiKey(
  input: { label: string; scopes: string[]; rateLimit?: number | null; note?: string },
  accessToken: string | null | undefined
): Promise<{ created?: CreatedApiKey; error?: string }> {
  try {
    const response = await fetch('/api/admin/api-keys', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(input),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      return { error: (data as { error?: string } | null)?.error || `签发失败（${response.status}）` };
    }
    const payload = data as { id: number; key: string; label: string };
    return { created: { id: payload.id, key: payload.key, label: payload.label } };
  } catch {
    return { error: '网络异常，未能完成签发' };
  }
}

// ── AI 模型接入（存云库；api_key 只有 SECURITY DEFINER 函数能读写） ──

const AI_MODEL_COLUMNS =
  'id,label,provider,base_url,model,api_key_hint,is_active,is_default,note,created_at,updated_at';

export async function fetchAiModels(): Promise<AiModelRow[]> {
  const { data, error } = await cloud.database
    .from('ai_models')
    .select(AI_MODEL_COLUMNS)
    .order('is_default', { ascending: false })
    .order('id', { ascending: true });
  if (error) {
    console.error('ai_models read failed:', error);
    return [];
  }
  return (data as unknown as AiModelRow[]) || [];
}

export async function createAiModel(input: {
  label: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  note?: string;
}): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_create_ai_model', {
    p_label: input.label,
    p_provider: input.provider,
    p_base_url: input.baseUrl,
    p_model: input.model,
    p_api_key: input.apiKey,
    p_note: input.note?.trim() || null,
  });
  return error ? describeAdminError(error.message) : null;
}

export async function setAiModel(id: number, isActive: boolean, isDefault: boolean): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_ai_model', {
    p_id: id,
    p_is_active: isActive,
    p_is_default: isDefault,
  });
  return error ? describeAdminError(error.message) : null;
}

export async function deleteAiModel(id: number): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_delete_ai_model', { p_id: id });
  return error ? describeAdminError(error.message) : null;
}

/**
 * 测一次连通性。走服务端：浏览器直连服务商会撞 CORS，而且密钥不该出现在前端网络面板里。
 * 传 apiKey 时测「还没入库的新模型」；只传 id 时由服务端从库里取出密钥再测。
 */
export type AiConnectTest =
  | { ok: true; status: number; latencyMs: number; model: string; sample: string }
  | { ok: false; error: string; status: number };

export async function testAiModel(
  input: { id?: number; provider?: string; baseUrl?: string; model?: string; apiKey?: string },
  // 参数保留只为兼容既有调用点：token 由 adminRequest 现取（见 lib/admin-fetch.ts），
  // 缓存的那一份可能已经被 SDK 的续期轮换掉了。
  _accessToken?: string | null
): Promise<AiConnectTest> {
  const result = await adminRequest('/api/admin/ai-models/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!result.ok) return { ok: false, status: result.status, error: result.message };

  const { response } = result;
  const data = (await response.json().catch(() => null)) as
    | { ok?: boolean; latencyMs?: number; model?: string; sample?: string; error?: string }
    | null;
  if (!response.ok) {
    return { ok: false, status: response.status, error: data?.error || `测试失败（${response.status}）` };
  }
  return {
    ok: true,
    status: 200,
    latencyMs: data?.latencyMs ?? 0,
    model: data?.model ?? input.model ?? '',
    sample: data?.sample ?? '',
  };
}

// ── 邀请码与账号激活 ──
//
// 建号策略：任何人登录都能建档案，但新档案落 `pending`——能读、不能写。
// 要真正用起来，得像管理员要一个邀请码。这样读者侧的门槛是「一个码」，
// 而不是「先注册、再找人手动改角色」这种要管理员盯着的事。

/**
 * 把库函数抛出的英文错误码翻成人话。
 *
 * 直接用 error.message 的话，用户会看到 `invalid_code` 这四个字母——
 * 而这恰恰是最需要说清楚的地方（码填错了 / 过期了 / 被别人用掉了，
 * 三种情况的处置完全不同）。
 */

/** 生成邀请码。返回值里的 `code` 是明文，**只此一次**，关掉弹窗就找不回来了。 */
export async function createInvite(
  role: UserRole,
  note: string,
  days: number
): Promise<{ ok: true; invite: CreatedInvite } | { ok: false; message: string }> {
  const { data, error } = await cloud.database.rpc('admin_create_invite', {
    p_role: role,
    p_note: note,
    p_days: days,
  });
  if (error) return { ok: false, message: describeInviteError(error.message) };
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return { ok: false, message: '邀请码生成失败，请重试' };
  return { ok: true, invite: row as CreatedInvite };
}

/** 邀请码列表。只有管理员能取（库里的 RLS 也这么判）。 */
export async function fetchInvites(limit = 50): Promise<Invite[]> {
  const { data, error } = await cloud.database.rpc('admin_list_invites', { p_limit: limit });
  if (error) {
    console.error('admin_list_invites failed:', error);
    return [];
  }
  return (data as Invite[]) || [];
}

/** 撤销一条尚未使用的邀请。 */
export async function revokeInvite(id: number): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_revoke_invite', { p_id: id });
  return error ? describeInviteError(error.message) : null;
}

/**
 * 兑换邀请码：把当前账号从 pending 激活为 active，并按码上指定的角色授权。
 *
 * 只升不降——码是 member 时不会把一个已经到 admin 的账号降回去（库里也是这么写的），
 * 否则管理员误点一次兑换就把自己降权了。
 */
export async function redeemInvite(
  code: string
): Promise<{ ok: true; profile: Profile } | { ok: false; message: string }> {
  const { data, error } = await cloud.database.rpc('redeem_invite', { p_code: code });
  if (error) return { ok: false, message: describeInviteError(error.message) };
  const row = unwrapProfile(data);
  if (!row) return { ok: false, message: '兑换成功但读不到账号状态，请刷新页面查看' };
  return { ok: true, profile: row };
}

/**
 * 设置「孤儿领养」恢复码。
 *
 * 为什么需要它：`claim_admin_when_orphaned` 的设计是「没有在职管理员时，
 * 任一有档案的人可申请接管」。原实现没有任何校验，等于管理员一被误停用，
 * 任何登录者都能拿到超管。加上恢复码之后，只有知道这个码的人能接管。
 * 码本身只存 md5，管理员自己也看不到明文——设完就得记住。
 */
export async function setRecoveryCode(code: string): Promise<string | null> {
  const { error } = await cloud.database.rpc('set_recovery_code', { p_code: code });
  return error ? describeInviteError(error.message) : null;
}
