import { createWorkBuddyCloud } from '@tencent-ai/workbuddy-cloud-sdk';

type FeedbackRow = {
  id: number;
  category: string;
  content: string;
  page_url: string | null;
  contact: string | null;
  created_at: string;
};

/** feedback 表的最小类型定义，让 insert 在编译期就能查出字段名写错。 */
export type FeedbackInsert = {
  category: string;
  content: string;
  page_url?: string | null;
  contact?: string | null;
};

export type UserRole = 'member' | 'admin';
export type UserStatus = 'active' | 'disabled';

export type Profile = {
  user_id: string;
  display_name: string;
  email: string;
  phone: string;
  org: string;
  role: UserRole;
  status: UserStatus;
  created_at: string;
  last_seen_at: string;
};

export type ArticleViewRow = {
  id: number;
  owner_id: string | null;
  session_id: string;
  article_id: string;
  article_title: string;
  source_name: string;
  path: string;
  referrer: string;
  created_at: string;
};

export type ArticleViewInsert = {
  session_id: string;
  article_id: string;
  article_title: string;
  source_name?: string;
  path?: string;
  referrer?: string;
};

export type ArticleLikeRow = {
  id: number;
  owner_id: string;
  article_id: string;
  article_title: string;
  created_at: string;
};

export type ArticleLikeInsert = {
  article_id: string;
  article_title: string;
};

export type AdminOverview = {
  users: number;
  active_users_7d: number;
  views_today: number;
  views_7d: number;
  views_total: number;
  likes_total: number;
  likes_7d: number;
};

export type AdminTopArticle = {
  article_id: string;
  article_title: string;
  view_count: number;
  like_count: number;
  last_viewed_at: string;
};

export type AdminActivity = {
  kind: string;
  article_id: string;
  article_title: string;
  actor: string;
  actor_role: string;
  created_at: string;
};

export type AdminUser = Profile & {
  view_count: number;
  like_count: number;
};

/**
 * 审计记录。表本身是服务端只写（RLS 开着且没有任何策略），
 * 客户端只能通过 admin_audit_logs() 这个函数读，且函数内部再校验 is_admin()。
 */
export type AuditLogRow = {
  id: number;
  created_at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  target_id: string | null;
  target_name: string | null;
  detail: Record<string, unknown> | null;
};

type Database = {
  public: {
    Tables: {
      feedback: {
        Row: FeedbackRow;
        Insert: FeedbackInsert;
        Update: Partial<FeedbackInsert>;
        Relationships: [];
      };
      profiles: {
        Row: Profile;
        Insert: Partial<Profile>;
        Update: Partial<Profile>;
        Relationships: [];
      };
      article_views: {
        Row: ArticleViewRow;
        Insert: ArticleViewInsert & { owner_id?: string | null };
        Update: Partial<ArticleViewInsert>;
        Relationships: [];
      };
      article_likes: {
        Row: ArticleLikeRow;
        Insert: ArticleLikeInsert & { owner_id?: string };
        Update: Partial<ArticleLikeInsert>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    // 云函数由 supabase-js 的 rpc 透传，具体返回结构在 src/lib/account.ts 里收口。
    Functions: Record<string, { Args?: Record<string, unknown>; Returns: unknown }>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

/**
 * 这三个值来自 workbuddy_cloud_service 的 publicConfig，属于可公开的客户端配置：
 * endpoint 是当前应用的发布域名，publishableKey 只标识应用、本身不含权限，
 * 服务端按 Origin 精确匹配校验，所以不要改成 localhost 或任何硬编码域名之外的地址。
 *
 * 单独导出是为了让服务端校验管理员身份时复用同一份配置（见 src/lib/admin-guard.ts），
 * 避免第二处硬编码的 endpoint 与这里漂移。
 */
export const cloudConfig = {
  endpoint: 'https://factoring-hot-news.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_hZW7EJzEdVDNghJsga67y2_nyOm66hV66RSuZp8FTTCvuFEeU7rBEL9',
} as const;

/** 云服务客户端（全站只初始化一次，Database / Auth / LLM 共用）。 */
export const cloud = createWorkBuddyCloud<Database>(cloudConfig);
