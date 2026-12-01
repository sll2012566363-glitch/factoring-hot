import { editorialExclusionReason, matchesCandidateTopic, matchesTopicSignal } from './relevance';

/** Invalid/missing model decisions must stay pending, never become rejection. */
export function readBatchDecisions(payload: unknown, ids: string[]): Map<string, boolean> {
  const results = new Map<string, boolean>();
  const object = payload as { items?: unknown; results?: unknown } | null;
  const items = Array.isArray(payload) ? payload : object?.items ?? object?.results;
  if (!Array.isArray(items)) return results;
  const seen = new Set<number>();
  for (const item of items) {
    if (!item || !Number.isInteger(item.index) || item.index < 1 || item.index > ids.length) continue;
    const id = ids[item.index - 1];
    // Duplicate indices are ambiguous, including conflicting decisions.
    if (seen.has(item.index)) { results.delete(id); continue; }
    seen.add(item.index);
    if (typeof item.relevant === 'boolean') results.set(id, item.relevant);
  }
  return results;
}

export function fallbackDecision(article: { title: string; link?: string; content?: string | null; excerpt?: string | null }): boolean | null {
  if (editorialExclusionReason(article.title, article.link)) return false;
  const text = `${article.title} ${article.content || ''} ${article.excerpt || ''}`;
  if (matchesTopicSignal(text)) return true;
  // 连宽泛行业关联（供应链+账期、票据+贴现等）都不命中时，模型也没有任何
  // 依据判它相关——直接淘汰，而不是留在待审队列里无限重试。
  // 旧逻辑对"完全无信号"也返回 null，结果 LLM 一旦不可用，当天抓到的几百篇
  // 全部堆在 pre_filtered=null，既进不了评分也进不了首页，抓取等于白跑。
  if (!matchesCandidateTopic(text)) return false;
  return null;
}
