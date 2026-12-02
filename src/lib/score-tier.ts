/**
 * 分数档位化。
 *
 * 为什么要做：模型给的原始分长期偏低（剔除零分后中位数只有 8，入选文章的中位数
 * 也只有 25），页面上满屏「25 分」「18 分」，读者第一反应是"这批文章质量不行"，
 * 而实际上入选的东西是经过相关性闸门 + 正文完整度 + 评分三道关的。
 *
 * 所以对外只给五档：100 / 90 / 80 / 70 / 60，每档有明确语义；
 * 内部排序、阈值、聚类最大分仍然用原始分（score 列不动），
 * 展示层统一走 toTierScore()，历史报告里的分数也一并被换算，不需要回填。
 *
 * —— 档位阈值怎么定的 ——
 * 取自当前 417 篇入选文章的实际分布：
 *   p90 = 53、p85 = 48、p75 = 39、p50 = 25、p25 = 16、p10 = 10
 * 于是把 48 / 38 / 22 / 10 作为分界，让入选稿大致落成
 *   100 分 ≈ 11%（顶端）、90 分 ≈ 14%、80 分 ≈ 30%、70 分 ≈ 35%、60 分 ≈ 10%
 * 这样中位数文章的显示分是 80，而不是原来的 25；区分度仍保留在档内排序上。
 */

/** 对外展示的五档。 */
export const SCORE_TIERS = [100, 90, 80, 70, 60] as const;
export type TierScore = (typeof SCORE_TIERS)[number];

/** 低于发布线的原始分不给档位——那些内容本来就不该出现在读者眼前。 */
export const TIER_FLOOR_RAW_SCORE = 6;

const CUTS: Array<{ min: number; tier: TierScore }> = [
  { min: 48, tier: 100 },
  { min: 38, tier: 90 },
  { min: 22, tier: 80 },
  { min: 10, tier: 70 },
];

/** 五档各自的含义，用于详情页/图例说明。 */
export const TIER_LABELS: Record<TierScore, { name: string; desc: string }> = {
  100: { name: '必读', desc: '当期主线级信号，值得优先通读' },
  90: { name: '重点', desc: '监管、司法或模式上的实质进展' },
  80: { name: '行业动态', desc: '有信息量、可作为行业背景跟踪' },
  70: { name: '一般动态', desc: '相关性成立，但增量信息有限' },
  60: { name: '备查', desc: '弱信号，留档备查' },
};

/** 原始分 → 档位分。低于发布线返回 null（前端显示"待评估"）。 */
export function toTierScore(rawScore: number | string | null | undefined): TierScore | null {
  if (rawScore === null || rawScore === undefined) return null;
  const value = Number(rawScore);
  if (!Number.isFinite(value)) return null;
  if (value < TIER_FLOOR_RAW_SCORE) return null;
  for (const cut of CUTS) {
    if (value >= cut.min) return cut.tier;
  }
  return 60;
}

/** 档位对应的语义名（"必读""重点"…）。 */
export function tierName(tier: TierScore | null | undefined): string {
  return tier ? TIER_LABELS[tier].name : '待评估';
}

/** 直接返回展示用文案，省得每处都写 `score != null ? ... : ...`。 */
export function formatTierScore(rawScore: number | string | null | undefined): string {
  const tier = toTierScore(rawScore);
  return tier === null ? '待评估' : `${tier} 分`;
}
