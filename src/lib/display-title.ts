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

/**
 * 句子级清洗：报告里的「本周主线」「编辑观点」是把多条标题拼成一句话的，
 * 每条标题自带的项目符号会残留在逗号后面（`…监管新闻2篇，· 租赁物评估…`）。
 * 这里只删掉紧跟标点或位于句首的装饰点，句中用作分隔的「·」保留。
 */
export function cleanInlineText(text: string | null | undefined): string {
  if (!text) return '';
  return text
    // 只认「句首」与「紧跟标点」两种位置；用空格隔开的 ` · ` 视为有意分隔，保留
    .replace(/(^|[，。；：、（）()])[\s\u3000]*[·•‧∙●○◆◇■□▪▫★☆※]+[ \u3000]*/g, '$1')
    .replace(/[\s\u3000]{2,}/g, ' ')
    .trim();
}
