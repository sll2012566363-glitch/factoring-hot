import { cloud } from '@/lib/cloud';
import type {
  AdminActivity,
  AdminOverview,
  AdminTopArticle,
  AdminUser,
  ArticleLikeRow,
  ArticleViewRow,
  AuditLogRow,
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

export async function fetchAdminUsers(): Promise<AdminUser[]> {
  const { data, error } = await cloud.database.rpc('admin_users');
  if (error) return [];
  return (data as AdminUser[]) || [];
}

export async function setUserRole(userId: string, role: UserRole): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_role', {
    p_user_id: userId,
    p_role: role,
  });
  return error ? error.message : null;
}

export async function setUserStatus(userId: string, status: UserStatus): Promise<string | null> {
  const { error } = await cloud.database.rpc('admin_set_status', {
    p_user_id: userId,
    p_status: status,
  });
  return error ? error.message : null;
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

const DELETE_ACCOUNT_ERRORS: Record<string, string> = {
  'not authenticated': '登录状态已失效，请重新登录后再试',
  cannot_delete_last_admin: '当前账号是唯一管理员，不能注销。请先把管理权限交给其他人。',
};/**
 * 注销账号：删除本人资料、点赞与阅读记录（数据库里是一个 SECURITY DEFINER 函数，
 * 只能删自己的，且会挡住「最后一个管理员」）。
 */
export async function deleteMyAccount(): Promise<string | null> {
  const { error } = await cloud.database.rpc('delete_my_account');
  if (!error) return null;
  return DELETE_ACCOUNT_ERRORS[error.message] || `注销失败：${error.message}`;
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
  if (error.message === 'forbidden') return '当前账号没有管理员权限';
  return `保存失败：${error.message}`;
}
