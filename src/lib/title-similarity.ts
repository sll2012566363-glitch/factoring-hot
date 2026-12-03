function normalizeTitle(title: string): string {
  return title
    .replace(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日]?(?:\s+\d{1,2}:\d{2})?/g, '')
    .replace(/[【】[\]（）()“”"'‘’·|｜—–\-_,，。！？!?:：;\s]/g, '');
}

function bigrams(text: string): Set<string> {
  const result = new Set<string>();
  for (let index = 0; index < text.length - 1; index++) {
    result.add(text.slice(index, index + 2));
  }
  return result;
}

/**
 * Jaccard 相似度（交集 ÷ 并集）。
 *
 * 保留它是因为既有单测和部分报表按这个口径统计；聚类判定已改用下面的
 * `titleOverlap`——原因见那里的注释。
 */
export function titleSimilarity(left: string, right: string): number {
  const a = bigrams(normalizeTitle(left));
  const b = bigrams(normalizeTitle(right));
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const value of a) if (b.has(value)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

/** 参与重叠系数判定的最短规范化标题长度。太短的标题二元组太少，容易被巧合撑到高分。 */
export const MIN_OVERLAP_TITLE_LENGTH = 10;

/**
 * 重叠系数（交集 ÷ 两个词集中较小者）——聚类判定用这个。
 *
 * 为什么不用 Jaccard：
 * 聚合类信源的标题（"XX 快讯丨……"）常比原发媒体长 2–3 倍，而两者讲的是同一件事。
 * Jaccard 的分母是并集，会被长标题的独有词稀释，于是"同一事件"被判成不相似；
 * 重叠系数按较小集合归一化，短标题的词大部分出现在长标题里时就能拿到高分。
 * 这也是开源阅读器 NewsBlur 的做法。
 *
 * 阈值换算：两标题等长、交集占 57% 时，Jaccard = 0.4，重叠系数 ≈ 0.57，
 * 所以换度量后原 0.4 的阈值对应到重叠系数约 0.57，聚类脚本取 0.6。
 */
export function titleOverlap(left: string, right: string): number {
  const leftNormalized = normalizeTitle(left);
  const rightNormalized = normalizeTitle(right);
  if (leftNormalized.length < MIN_OVERLAP_TITLE_LENGTH) return 0;
  if (rightNormalized.length < MIN_OVERLAP_TITLE_LENGTH) return 0;

  const a = bigrams(leftNormalized);
  const b = bigrams(rightNormalized);
  if (a.size === 0 || b.size === 0) return 0;

  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let intersection = 0;
  for (const value of small) if (large.has(value)) intersection++;
  return intersection / small.size;
}
