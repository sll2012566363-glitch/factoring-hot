/**
 * 反馈的展示口径（纯函数，可在 Node 里直接测）。
 *
 * 这里只做「把库里那几列翻译成人能看的字」，不碰网络。
 * 为什么要单独一层：分类名很长（「信源该收录但没收录 / 该下架但还在抓」），
 * 直接塞进表格会把列宽撑爆；而同一个分类在筛选器、列表、统计里要显示成同一个短名，
 * 分散在组件里写三遍迟早漂移。
 */

import { FEEDBACK_REASONS } from './feedback-reasons';

export type FeedbackStatus = 'open' | 'handled' | 'ignored';

export const FEEDBACK_STATUSES: FeedbackStatus[] = ['open', 'handled', 'ignored'];

export type FeedbackTone = 'navy' | 'red' | 'gold' | 'muted';

export type FeedbackStatusMeta = { label: string; tone: FeedbackTone; hint: string };

const STATUS_META: Record<FeedbackStatus, FeedbackStatusMeta> = {
  open: { label: '待处理', tone: 'red', hint: '还没人看过' },
  handled: { label: '已处理', tone: 'navy', hint: '已确认并处置' },
  ignored: { label: '不处理', tone: 'muted', hint: '看过，判定不必改' },
};

/** 库里出现没见过的状态值时不要炸，原样回显。 */
export function describeFeedbackStatus(raw: string | null | undefined): FeedbackStatusMeta {
  if (raw && raw in STATUS_META) return STATUS_META[raw as FeedbackStatus];
  return { label: raw || '未知', tone: 'muted', hint: '状态值不在预期内' };
}

export function isOpen(status: string | null | undefined): boolean {
  return (status || 'open') === 'open';
}

/** 长分类名 → 表格里用的短名。顺序与 FEEDBACK_REASONS 一一对应。 */
const CATEGORY_SHORT: Record<string, string> = {
  [FEEDBACK_REASONS[0]]: '信源收录',
  [FEEDBACK_REASONS[1]]: '分类评分',
  [FEEDBACK_REASONS[2]]: '正文质量',
  [FEEDBACK_REASONS[3]]: '话题聚类',
  [FEEDBACK_REASONS[4]]: '日报周报',
  [FEEDBACK_REASONS[5]]: '其他',
};

export function shortCategory(category: string | null | undefined): string {
  const raw = category || '';
  if (CATEGORY_SHORT[raw]) return CATEGORY_SHORT[raw];
  if (raw.length <= 8) return raw || '未分类';
  return `${raw.slice(0, 8)}…`;
}

/**
 * 只留路径：库里的 page_url 带 sharecode 之类的查询串，原样显示又长又没信息量。
 * 解析不了就退回原字符串（不外抛，反馈页面的地址可能是任意来源）。
 */
export function pagePath(pageUrl: string | null | undefined): string {
  const raw = (pageUrl || '').trim();
  if (!raw) return '—';
  try {
    const url = new URL(raw);
    const path = url.pathname === '/' ? '/' : url.pathname.replace(/\/$/, '');
    return path || '/';
  } catch {
    return raw;
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 提交至今过了几天（向下取整，最小 0）。时间无效返回 null。 */
export function waitingDays(createdAt: string | null | undefined, now: number = Date.now()): number | null {
  if (!createdAt) return null;
  const stamp = Date.parse(createdAt);
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, Math.floor((now - stamp) / DAY_MS));
}

/**
 * 「等了多久」这句话。
 * 已处理的不说等了几天——它已经结束了，再说会让人以为还欠着。
 */
export function describeWaiting(
  status: string | null | undefined,
  createdAt: string | null | undefined,
  now: number = Date.now()
): string {
  if (!isOpen(status)) return '—';
  const days = waitingDays(createdAt, now);
  if (days === null) return '时间未知';
  if (days === 0) return '今天提交';
  if (days === 1) return '已等 1 天';
  return `已等 ${days} 天`;
}

export type FeedbackCounts = { total: number; open: number; handled: number; ignored: number };

export function countByStatus(rows: Array<{ status?: string | null }>): FeedbackCounts {
  const counts: FeedbackCounts = { total: rows.length, open: 0, handled: 0, ignored: 0 };
  for (const row of rows) {
    const status = row.status || 'open';
    if (status === 'open') counts.open += 1;
    else if (status === 'handled') counts.handled += 1;
    else if (status === 'ignored') counts.ignored += 1;
  }
  return counts;
}

/**
 * 列表排序：待处理在前，然后按提交时间倒序。
 * 服务端已经排过一次，这里再排是为了本地改完状态后不必重新拉整表。
 */
export function sortForReview<T extends { status?: string | null; created_at: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const aOpen = isOpen(a.status) ? 0 : 1;
    const bOpen = isOpen(b.status) ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  });
}

/**
 * 提交时用哪个备注。
 *
 * 编辑框里显示的是「草稿 ?? 原备注」，所以提交也必须用同一套回退：
 * 只看草稿的话，没编辑过的行会传 undefined，库里把 undefined 当成「清空」，
 * 于是点一下「重新打开」就把原有备注抹掉了。空串是有意义的输入（表示要清空），
 * 所以不能用 `||` 回退。
 */
export function resolveNote(
  draft: string | undefined,
  existing: string | null | undefined
): string | null {
  const value = draft ?? existing ?? null;
  return value === null ? null : value;
}
