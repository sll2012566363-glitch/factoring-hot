import { createWorkBuddyCloud } from '@tencent-ai/workbuddy-cloud-sdk';
import { cloudConfig } from '@/lib/cloud-config';

export { cloudConfig };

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
  /** 最近一次「真正登录」（record_login 写入），每次登录都会刷新；区别于每次访问都会变的 last_seen_at */
  last_login_at?: string | null;
  /** 上次登录用的方式：phone / email / wechat / workbuddy / other */
  last_login_method?: string | null;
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

export type ArticleFavoriteRow = {
  id: number;
  owner_id: string;
  article_id: string;
  article_title: string;
  created_at: string;
};

export type ArticleFavoriteInsert = {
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
      article_favorites: {
        Row: ArticleFavoriteRow;
        Insert: ArticleFavoriteInsert & { owner_id?: string };
        Update: Partial<ArticleFavoriteInsert>;
        Relationships: [];
      };
      // 公开只读（RLS: USING(true)），写入只能走 admin_set_ai_control()。
      ai_controls: {
        Row: { purpose: string; enabled: boolean; updated_at: string; updated_by: string | null; note: string | null };
        Insert: { purpose: string; enabled?: boolean; note?: string | null };
        Update: { enabled?: boolean; note?: string | null };
        Relationships: [];
      };
      // AI 模型接入配置：RLS 仅管理员可读；api_key 列没有授权给 authenticated，
      // 只有 SECURITY DEFINER 的 admin_* 函数能读写它，客户端的 select 永远拿不到明文。
      ai_models: {
        Row: {
          id: number;
          label: string;
          provider: string;
          base_url: string;
          model: string;
          api_key_hint: string | null;
          is_active: boolean;
          is_default: boolean;
          note: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          label: string;
          provider?: string;
          base_url: string;
          model: string;
          api_key_hint?: string | null;
          is_active?: boolean;
          is_default?: boolean;
          note?: string | null;
        };
        Update: Partial<{ label: string; provider: string; base_url: string; model: string; model_hint: string; is_active: boolean; is_default: boolean; note: string | null }>;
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
 * 云服务客户端（全站只初始化一次，Database / Auth / LLM 共用）。
 *
 * 配置取自 `@/lib/cloud-config`（单独成文件是为了让 Node 脚本也能读同一份值，
 * 而不必把浏览器向的 SDK 拖进脚本）。endpoint 是当前应用的发布域名，
 * publishableKey 只标识应用、本身不含权限，服务端按 Origin 精确匹配校验，
 * 所以不要改成 localhost 或任何硬编码域名之外的地址。
 */
export const cloud = createWorkBuddyCloud<Database>(cloudConfig);
