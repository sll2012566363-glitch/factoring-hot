/**
 * 头版副条挑选。
 *
 * 版面诉求是「头条、第二、第三条各说一件事」，所以第一选择是栏目不同。
 * 但保理是垂直行业，一天落进同一个栏目是常态——2026-12-04 当天 6 篇全在
 * 「监管政策」。当时按"第二条必须换栏目"的硬规则，候选被一次性清空，
 * 右栏留下 314px 整块空白，看上去像版面没排完。
 *
 * 所以改成三级放宽：
 *   1. 不同栏目 + 不同信源 —— 理想版面
 *   2. 允许同栏目，仍要求不同信源 —— 同栏目不同机构，仍是不同声音
 *   3. 连信源也允许重复 —— 兜底，宁可同源也不留空栏
 */

export interface FrontCandidate {
  id: string;
  source_name: string;
  category: string;
}

export function pickSideArticles<T extends FrontCandidate>(
  ranked: T[],
  lead: T | null,
  limit = 2
): T[] {
  if (!lead) return [];

  const side: T[] = [];
  const usedSources = new Set<string>([lead.source_name]);

  const take = (allowSameCategory: boolean, allowSameSource: boolean) => {
    for (const article of ranked.slice(1)) {
      if (side.length >= limit) return;
      if (side.some((item) => item.id === article.id)) continue;
      // 只有「第一条副条」需要错开栏目；第三条本来就可以和第二条同栏目
      if (!allowSameCategory && side.length === 0 && article.category === lead.category) continue;
      if (!allowSameSource && usedSources.has(article.source_name)) continue;
      side.push(article);
      usedSources.add(article.source_name);
    }
  };

  take(false, false);
  if (side.length < limit) take(true, false);
  if (side.length === 0) take(true, true);

  return side;
}
