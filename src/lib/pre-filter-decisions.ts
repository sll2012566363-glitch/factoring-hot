import { editorialExclusionReason, matchesTopicSignal } from './relevance';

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
  if (matchesTopicSignal(`${article.title} ${article.content || ''} ${article.excerpt || ''}`)) return true;
  return null;
}
