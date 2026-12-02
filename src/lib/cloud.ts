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

type Database = {
  public: {
    Tables: {
      feedback: {
        Row: FeedbackRow;
        Insert: FeedbackInsert;
        Update: Partial<FeedbackInsert>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};

/**
 * 云服务客户端（全站只初始化一次，Database / LLM 共用）。
 *
 * 这三个值来自 workbuddy_cloud_service 的 publicConfig，属于可公开的客户端配置：
 * endpoint 是当前应用的发布域名，publishableKey 只标识应用、本身不含权限，
 * 服务端按 Origin 精确匹配校验，所以不要改成 localhost 或任何硬编码域名之外的地址。
 */
export const cloud = createWorkBuddyCloud<Database>({
  endpoint: 'https://factoring-hot-news.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_hZW7EJzEdVDNghJsga67y2_nyOm66hV66RSuZp8FTTCvuFEeU7rBEL9',
});
