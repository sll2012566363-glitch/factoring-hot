'use client';

import { cloud } from '@/lib/cloud';

const SESSION_KEY = 'fh_visitor_session';

function getSessionId(): string {
  try {
    const existing = window.localStorage.getItem(SESSION_KEY);
    if (existing) return existing;
    const next =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `s_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    window.localStorage.setItem(SESSION_KEY, next);
    return next;
  } catch {
    return `s_${Date.now()}`;
  }
}

function beijingDayKey(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

/**
 * 记录一次文章阅读。同一浏览器同一篇文章每天只记一次，
 * 避免刷新把浏览量刷成虚假热度。记录失败不影响阅读。
 */
export async function recordArticleView(input: {
  articleId: string;
  articleTitle: string;
  sourceName?: string;
}): Promise<void> {
  try {
    const dedupeKey = `fh_viewed_${input.articleId}_${beijingDayKey()}`;
    if (window.localStorage.getItem(dedupeKey)) return;

    const { error } = await cloud.database.from('article_views').insert({
      session_id: getSessionId(),
      article_id: input.articleId,
      article_title: input.articleTitle,
      source_name: input.sourceName || '',
      path: window.location.pathname,
      referrer: document.referrer || '',
    });
    if (!error) window.localStorage.setItem(dedupeKey, '1');
  } catch {
    // 浏览统计属于旁路能力，失败静默，不打扰阅读。
  }
}
