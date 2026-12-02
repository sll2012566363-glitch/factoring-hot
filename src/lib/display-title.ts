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

/**
 * 摘要清洗：把来源站点塞在摘要里的元数据噪音切掉。
 *
 * 常见两种：
 *   1. 「标题 发表时间:2026-12-2 8:51:06 文章来源:互联网 文章作者:admin 浏览次数:157 正文…」
 *   2. 「发布时间：… 来源：… 文章类型：… 索引号：… 正文…」（前端渲染站，正文没渲染出来时只剩这些）
 * 这些都是模板/站点表头，读起来像页面出错了。只切表头，不动正文。
 */
const META_KEYS = '发表时间|发布时间|发布日期|来源|文章来源|文章作者|浏览次数|点击次数|阅读次数'
  + '|文章类型|索引号|主题分类|办文部门|发文日期|公文名称|文号|编辑|作者|浏览|点击量|访问量|字号';

export function cleanExcerpt(text: string | null | undefined): string {
  if (!text) return '';
  let out = String(text);

  // 1) 模板占位符（前端渲染站没渲染完全时残留）
  out = out.replace(/\{\{[^{}]{1,80}\}\}/g, ' ');

  // 2) 开头连续出现的「键：值」表头（可多轮）
  const leadingMeta = new RegExp(`^[\\s\\u3000]*(?:${META_KEYS})\\s*[:：]\\s*[^\\s，。；]{0,40}[\\s\\u3000]*`);
  for (let i = 0; i < 12 && leadingMeta.test(out); i++) {
    out = out.replace(leadingMeta, '');
  }

  // 3) 标题后面紧跟着的表头（发表时间…浏览次数:N），出现在开头附近才切
  const inlineMeta = /(?:发表时间|发布时间|发布日期)\s*[:：][\s\S]{0,160}?(?:浏览次数|点击次数|阅读次数|访问量|点击量)\s*[:：]\s*\d+\s*/g;
  out = out.replace(inlineMeta, ' ');

  return out
    .replace(/^[\s\u3000·•‧∙|｜,，:：;；]+/, '')
    .replace(/[\s\u3000]{2,}/g, ' ')
    .trim();
}
