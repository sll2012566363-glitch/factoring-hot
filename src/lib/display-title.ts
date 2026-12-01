/**
 * 展示层标题清洗。
 *
 * 部分信源（如协会公众号）在标题前带项目符号「· 」「• 」「●」或 `【】` 外的空白，
 * 直接上版面时会在衬线大标题前留下一个孤立的点，观感上像是排版错误。
 * 这里只处理**行首的装饰符号**，不改动标题正文，也不改数据库里的原值。
 */
export function cleanDisplayTitle(title: string | null | undefined): string {
  if (!title) return '';
  return title
    // 行首项目符号 + 可选空白
    .replace(/^[\s\u3000]*[·•‧∙●○◆◇■□▪▫★☆※]+[\s\u3000]*/, '')
    // 折叠中间连续空白
    .replace(/[\s\u3000]{2,}/g, ' ')
    .trim();
}
