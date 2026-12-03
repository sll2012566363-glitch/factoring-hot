import type { ArticleLikeRow, ArticleViewRow, Profile } from '@/lib/cloud';

/**
 * 个人数据导出。
 *
 * 只导出「本人能看到的那些行」——账号资料、点赞、阅读记录。不含任何他人数据，
 * 也不含审计日志（那是风控记录，不属于个人资料）。
 * 结构固定并带 schemaVersion：以后加字段不至于让旧文件读不出来。
 */

export type AccountExport = {
  schemaVersion: '1';
  exportedAt: string;
  note: string;
  account: {
    displayName: string;
    email: string;
    phone: string;
    org: string;
    role: string;
    status: string;
    createdAt: string;
    lastSeenAt: string;
  };
  counts: { likes: number; views: number };
  likes: Array<{ articleId: string; articleTitle: string; createdAt: string }>;
  views: Array<{ articleId: string; articleTitle: string; sourceName: string; path: string; createdAt: string }>;
};

export function buildAccountExport(
  profile: Profile | null,
  likes: ArticleLikeRow[],
  views: ArticleViewRow[],
  now: number = Date.now()
): AccountExport {
  return {
    schemaVersion: '1',
    exportedAt: new Date(now).toISOString(),
    note: '保理 HOT 站内个人数据导出：仅含本人可读内容，不含他人数据与风控审计记录。',
    account: {
      displayName: profile?.display_name ?? '',
      email: profile?.email ?? '',
      phone: profile?.phone ?? '',
      org: profile?.org ?? '',
      role: profile?.role ?? '',
      status: profile?.status ?? '',
      createdAt: profile?.created_at ?? '',
      lastSeenAt: profile?.last_seen_at ?? '',
    },
    counts: { likes: likes.length, views: views.length },
    likes: likes.map((row) => ({
      articleId: row.article_id,
      articleTitle: row.article_title,
      createdAt: row.created_at,
    })),
    views: views.map((row) => ({
      articleId: row.article_id,
      articleTitle: row.article_title,
      sourceName: row.source_name,
      path: row.path,
      createdAt: row.created_at,
    })),
  };
}

/** 文件名带北京时间日期，下载多个版本时不至于互相覆盖。 */
export function exportFileName(now: number = Date.now()): string {
  const beijing = new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '');
  return `保理HOT-我的数据-${beijing}.json`;
}
