/**
 * 对外可见性规则：网站是发布物，不是编辑部后台。
 *
 * "待复核/待终审/待 AI 评估"属于内部生产状态。这些内容曾经以
 * 「待复核线索」栏目、条目角标、报告摘要句式出现在前台，读者会以为
 * 站点没做完。规则集中在这里，任何展示层/清洗脚本共用一份判断。
 */

/** 只有终审通过的文章才能对外展示 */
export function isPublishableArticle(article: any): boolean {
  if (!article || typeof article !== 'object') return false;
  // 历史报告里可能残留 review_tier: 'signal'
  if (article.review_tier === 'signal') return false;
  if (article.is_selected === false) return false;
  if (article.status && article.status !== 'selected') return false;
  return true;
}

/** 编辑部流程状态的文字特征 */
export const WORKFLOW_STATE_PATTERN = /待复核|待终审|待\s?AI\s?评估/;

/** 整个段落都该隐藏（栏目 id / tier / 标题命中） */
export function isHiddenSection(section: any): boolean {
  if (!section) return false;
  const id = String(section.id || '');
  const name = String(section.name || section.title || '');
  if (id === 'review_signals' || id === 'source_signals') return true;
  if (section.tier === 'review_signals' || section.tier === 'signal') return true;
  return WORKFLOW_STATE_PATTERN.test(name);
}

/** 子栏目隐藏规则：标题命中，或条目全部是待复核线索 */
export function isHiddenSubsection(subsection: any): boolean {
  if (!subsection) return false;
  if (WORKFLOW_STATE_PATTERN.test(String(subsection.title || subsection.name || ''))) return true;
  const items: any[] = subsection.articles || [];
  return items.length > 0 && items.every((item) => !isPublishableArticle(item));
}

export function visibleSections<T>(sections: T[] | null | undefined): T[] {
  return (sections || []).filter((section) => !isHiddenSection(section));
}

export function visibleSubsections<T>(subsections: T[] | null | undefined): T[] {
  return (subsections || []).filter((sub) => !isHiddenSubsection(sub));
}

export function visibleArticles<T>(articles: T[] | null | undefined): T[] {
  return (articles || []).filter((article) => isPublishableArticle(article));
}

/** 报告正文里"共展示 N 篇…其中终审精选 X 篇、待复核线索 Y 篇"这类句式的清洗 */
export function cleanReportSummary(text: string | null | undefined): string {
  if (!text) return text || '';
  let out = String(text);

  out = out.replace(
    /共展示(\d+)篇可读行业资讯，其中终审精选(\d+)篇、待复核线索\d+篇。/g,
    '共收录$2篇行业资讯。',
  );
  out = out.replace(
    /共展示(\d+)篇有正文资讯，其中终审精选(\d+)篇、待复核线索\d+篇；/g,
    '共收录$2篇有正文资讯；',
  );
  out = out.replace(
    /共展示(\d+)篇有正文行业资讯，其中终审精选(\d+)篇、待复核线索\d+篇。/g,
    '共收录$2篇有正文行业资讯。',
  );
  out = out.replace(/其中终审精选(\d+)篇、待复核线索\d+篇/g, '其中精选$1篇');
  out = out.replace(/暂无新增终审行业资讯；?系统仍在持续抓取、评分与核验。/g, '暂无新增行业资讯。');
  out = out.replace(/本期保留\d+篇有正文待复核线索。/g, '');
  out = out.replace(/下方保留近7日(\d+)篇可读精选/g, '下方保留近7日$1篇精选');
  out = out.replace(/可读行业资讯/g, '行业资讯');

  // 兜底：仍带流程状态的整句丢弃
  out = out
    .split(/(?<=[。；])/)
    .filter((sentence) => !WORKFLOW_STATE_PATTERN.test(sentence))
    .join('');

  return out.replace(/。(。+)/g, '。').replace(/[ \t]+/g, '').trim();
}
