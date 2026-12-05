import * as cheerio from 'cheerio';
import { encodeImgProxySrc } from './img-proxy';

/**
 * 统一的正文 HTML 提取（page.tsx 实时抓取 / enrich-articles / backfill-html 共用）。
 * wx-kit 思路：找到内容容器取 innerHTML，保留原始结构与图片；
 * 多源适配：多选择器 + 噪音清理 + 链接密度剪枝 + <p> 拼接降级。
 */

export const CONTENT_SELECTORS = [
  // Specific article containers must precede broad `.content` shells.
  '#js_content', // 微信公众号正文
  '#endText', '.newsText', '.detailContent', '.articleWrap', '.entity_content',
  // Drupal Layout Builder 的正文块（FCI 等国际协会站）：类名形如
  // block-field-blocknode<content-type>body，容器里只有正文，比外层 .content / main
  // 干净得多——外层裹着整站导航，剪枝后剩下的往往是菜单而不是文章。
  '[class*="block-field-blocknode"][class*="body"]',
  // TXF 等 Bootstrap 站点：正文在 .article-body，外层 .row 里混着栏目介绍。
  '.article-body',
  // WordPress 正文容器（GTR 等）。必须排在裸 `article` 前面：WordPress 的
  // `<article>` 里还裹着分享条、相关阅读、作者卡，剪枝一过就只剩空壳，
  // 而选择器是「命中即停」，排前面的错了后面的正确容器就没机会。
  '.entry-content', '.post_content',
  'article', '.article-content', '#content',
  '.post-body', '.TRS_Editor', '.text',
  '.detail-content', '.news-content', '.content',
];

export const REMOVE_SELECTORS = [
  // 按标签名
  'script', 'style', 'nav', 'header', 'footer', 'aside', 'form',
  'iframe', 'button', 'input', 'select',
  // 广告与侧栏
  '.ad', '.advertisement', '.sidebar', '.comment', '.comments',
  '.share', '.social-share', '.related',
  // 面包屑与分页
  '.breadcrumb', '.crumb', '.pagination', '.copyright',
  // 工具栏
  '.toolbar', '.topbar', '.login', '.search-box', '.position', '.path',
  // 中文新闻站常见导航栏容器（class/id 含这些关键词的一律当导航删）
  '[class*="top-bar"]', '[class*="topbar"]', '[class*="nav-bar"]', '[class*="navbar"]',
  '[class*="user-nav"]', '[class*="userNav"]', '[class*="head-nav"]', '[class*="headnav"]',
  '[class*="site-nav"]', '[class*="sitenav"]', '[class*="main-nav"]', '[class*="mainnav"]',
  '[id*="top-bar"]', '[id*="topbar"]', '[id*="nav-bar"]', '[id*="navbar"]',
  '[class*="login-bar"]', '[class*="loginbar"]', '[class*="member-bar"]',
  '[class*="tool-bar"]', '[class*="toolbar"]', '[class*="func-bar"]',
  '[class*="subscription"]', '[class*="subscribe"]', '[class*="activate"]',
  '[class*="cart"]', '[class*="shopping"]',
  '[class*="jigou"]',   /* 经观智讯等机构入口 */
  '[class*="smart-news"]', '[class*="smartinfo"]',
  // 政府站无障碍 / 简繁转换工具条（天津 jrgz.tj.gov.cn 等站正文顶部常混入）
  //   <a id="simplifiedLink">简体</a><span class="jgline">|</span>
  //   <a id="translateLink">繁体</a><a id="toolbarSwitch">无障碍</a>
  //   <a id="zzmsbtn"><img class="wza-img">…</a><span>长者模式</span>
  '#simplifiedLink', '#traditionalLink', '#translateLink', '#toolbarSwitch', '#zzmsbtn',
  '.wza-img', '.jgline',
  '[id*="simplifiedLink"]', '[id*="translateLink"]', '[id*="traditionalLink"]',
  '[id*="toolbarSwitch"]', '[id*="zzms"]', '[id*="wza-"]', '[class*="wza-"]', '[class*="jgline"]',
].join(', ');

/** 链接密度剪枝：文本大半是链接的块（导航/页脚/推荐列表）直接删 */
function pruneLinkDenseBlocks($: cheerio.CheerioAPI, $root: any) {
  $root.children().each((_i: number, el: any) => {
    const $el = $(el);
    const text = $el.text().replace(/\s+/g, ' ').trim();
    if (text.length < 30) return;
    const links = $el.find('a');
    if (links.length < 5) return;
    let linkTextLen = 0;
    links.each((_j: number, a: any) => {
      linkTextLen += $(a).text().replace(/\s+/g, ' ').trim().length;
    });
    if (linkTextLen / text.length > 0.6) {
      $el.remove();
    } else {
      // 递归一层，处理"大容器里嵌着导航块"的情况
      pruneLinkDenseBlocks($, $el);
    }
  });
}

/** 页脚/样板文案剪枝：版权声明、备案号等站点固定话术 */
const BOILERPLATE_RE = /(版权所有|All Rights Reserved|ICP备\s*\d|公网安备|广告招商|客服邮箱|未经授权\s*不得转载|免责声明|您当前的位置|当前位置[:：]|扫一扫在手机打开|分享到[:：]?|责任编辑[:：]|上一篇[:：]?|下一篇[:：]?)/;
function pruneBoilerplate($: cheerio.CheerioAPI, $root: any) {
  $root.find('p, div, section, span').each((_i: number, el: any) => {
    const $el = $(el);
    const text = $el.text().replace(/\s+/g, ' ').trim();
    if (text.length > 0 && text.length < 300 && BOILERPLATE_RE.test(text)) {
      $el.remove();
    }
  });
}

/**
 * 前缀噪音剥离：正文容器顶部常混入导航栏/登录栏/订阅栏等非正文元素。
 * 从容器头部逐个检查直接子元素，命中导航特征则删除，直到遇到真正的正文内容。
 *
 * 导航特征：
 *  - 文本含 登录/注册/退出/激活/订阅/购物车/电子版 等关键词
 *  - 文本极短（<30字符）且包含链接
 *  - 元素 class/id 含 nav/top-bar/login/head/member/tool/cart 等
 */
const NAV_KEYWORDS = /登录|注册|退出|激活|电子版|购物车|经观智讯|智讯|Subscribe|subscribe|Login|login|Register|Sign\s*in|Cart|cart|会员|VIP/;
function stripLeadingNoise($: cheerio.CheerioAPI, $root: any): void {
  // 最多剥前 8 个子元素，防止误删正文
  let stripped = 0;
  const MAX_STRIP = 8;

  $root.children().each((_i: number, el: any) => {
    if (stripped >= MAX_STRIP) return false; // 停止遍历

    const $el = $(el);
    const tag = el.tagName?.toLowerCase() || '';
    const cls = ($el.attr('class') || '') + ' ' + ($el.attr('id') || '');
    const text = $el.text().replace(/\s+/g, ' ').trim();
    const linkCount = $el.find('a').length;
    const imgCount = $el.find('img').length;

    // 无障碍 / 简繁工具条（结构特征最可靠）：天津政府站正文顶部的
    // 「简体|繁体|无障碍|长者模式」按钮行，含 zzms 无障碍 logo 图。
    const hasAccessibilityToolbar = $el.find(
      '[id*="simplifiedLink"],[id*="translateLink"],[id*="traditionalLink"],[id*="toolbarSwitch"],[id*="zzms"],[class*="wza-"]'
    ).length > 0;
    // 简繁/无障碍按钮行的文本特征：只有"简体|繁体|无障碍|长者模式"这类短词时才判工具条
    const isToolbarText = text.length > 0 && text.length < 40 &&
      /(简体|繁体|无障碍|长者模式|简繁|读屏|关怀版|适老)/.test(text);

    // 导航特征命中 → 删除
    const isNavLike =
      NAV_KEYWORDS.test(text) ||
      NAV_KEYWORDS.test(cls) ||
      /(nav|top-?bar|head-?nav|user-?nav|login-?bar|tool-?bar|member|func-?bar|subscription)/i.test(cls);

    if (hasAccessibilityToolbar || isToolbarText || isNavLike || (text.length < 30 && linkCount > 0)) {
      $el.remove();
      stripped++;
      // 不 return false → 继续检查下一个兄弟元素
    } else if (text.length === 0 || tag === 'script' || tag === 'style') {
      // 空标签 / 脚本 → 也删
      $el.remove();
      stripped++;
    } else if (text.length > 80 || imgCount > 0) {
      // 有真实内容的元素（长文本 / 含真图）→ 停止剥离
      return false;
    } else {
      // 不确定是什么但也不像导航 → 停止
      return false;
    }

    return undefined; // 继续下一个
  });
}

/**
 * XSS 清洗：清除 on* 事件属性、javascript:/vbscript:/data: 协议链接，
 * 删除 embed/object/svg/math/applet/portal 等可执行/外链危险标签。
 * 在正文 HTML 经 dangerouslySetInnerHTML 渲染前必须调用。
 */
function sanitizeHtml($: cheerio.CheerioAPI, $root: any): void {
  // 补删可执行/外链危险标签（REMOVE_SELECTORS 已删 script/style/iframe）
  $root.find('embed, object, svg, math, applet, portal, base, meta, link').remove();

  // 遍历所有元素，清除危险属性
  $root.find('*').each((_i: number, el: any) => {
    const attribs = el.attribs || {};
    for (const key of Object.keys(attribs)) {
      const val = String(attribs[key] || '');
      // 1) on* 事件属性（onclick/onerror/onload...）一律删
      if (/^on/i.test(key)) {
        $(el).removeAttr(key);
        continue;
      }
      // Inline CSS can carry scriptable URLs or legacy expression() payloads.
      if (/^style$/i.test(key) && /(expression\s*\(|url\s*\(\s*["']?\s*(?:javascript|vbscript|data):)/i.test(val)) {
        $(el).removeAttr(key);
        continue;
      }
      // 2) URL 类属性拦截 javascript:/vbscript:/data: 协议
      if (
        /^(href|src|action|formaction|xlink:href|background|dynsrc|lowsrc|ping|poster|cite|data|usemap|longdesc)$/i.test(key)
        && /^\s*(javascript|vbscript|data):/i.test(val)
      ) {
        $(el).removeAttr(key);
      }
    }
  });
}

export interface ExtractedContent {
  html: string;
  coverImage: string | null;
}

/**
 * 从整页 cheerio 实例中提取正文 HTML。
 * @param $ cheerio.load(rawHtml) 的结果（会被就地修改）
 * @param baseUrl 原文 URL，用于解析相对图片路径
 */
export function extractContentHtml($: cheerio.CheerioAPI, baseUrl: string): ExtractedContent {
  // 少数旧站把完整文章包在 <form> 中（万联网即如此）；不能全局删 form 后
  // 再找正文。保留包含已知文章容器的 form，其余表单仍视作页面噪音清理。
  const removeSelectors = REMOVE_SELECTORS.split(',').map((selector) => selector.trim()).filter((selector) => selector && selector !== 'form').join(', ');
  $(removeSelectors).remove();
  $('form').each((_i, form) => {
    if (!$(form).find('.entity_content, article, .article-content, .newsText, .detailContent').length) $(form).remove();
  });

  let $content: any = null;
  let bestScore = 0;
  // 万联网资讯页的通用 `.content` 容器包含大量推荐/导航，文本量会压过正文；
  // 实际正文固定在 `.entity_content`，必须优先锁定，避免把空壳侧栏当正文。
  try {
    if (new URL(baseUrl).hostname.endsWith('10000link.com')) {
      const $entity = $('.entity_content').first();
      if ($entity.text().replace(/\s+/g, ' ').trim().length > 80) {
        $content = $entity;
        bestScore = Number.POSITIVE_INFINITY;
      }
    }
  } catch { /* generic extraction below */ }
  for (const sel of CONTENT_SELECTORS) {
    if ($content) break;
    $(sel).each((_i, el) => {
      const $el = $(el);
      const text = $el.text().replace(/\s+/g, ' ').trim();
      const links = $el.find('a');
      const linkText = links.toArray().reduce((sum, link) => sum + $(link).text().replace(/\s+/g, ' ').trim().length, 0);
      const score = text.length + $el.find('p').length * 120 + $el.find('img').length * 80 - linkText * 2;
      if (text.length > 80 && score > bestScore) { $content = $el; bestScore = score; }
    });
  }

  // 封面图：og:image 优先（过滤太小的图标）
  const ogImage = $('meta[property="og:image"]').attr('content') ||
                  $('meta[name="og:image"]').attr('content') ||
                  $('meta[property="twitter:image"]').attr('content');
  let coverImage: string | null = null;
  if (ogImage) {
    try {
      const candidate = new URL(ogImage, baseUrl).href;
      coverImage = looksLikeRealImage(candidate) ? candidate : null;
    } catch { /* skip */ }
  }

  // 降级：不整体兜 body（会吞导航/页脚），改为拼接正文段落
  if (!$content) {
    const $body = $('body');
    const parts: string[] = [];
    $body.find('p, figure').each((_i: number, el: any) => {
      const $el = $(el);
      const t = $el.text().replace(/\s+/g, ' ').trim();
      if (t.length > 20 || $el.find('img').length > 0) {
        parts.push($.html(el));
      }
    });
    if (parts.length > 0) {
      const $wrapped = cheerio.load(`<div id="__fallback">${parts.join('')}</div>`);
      const $fb = $wrapped('#__fallback');
      pruneBoilerplate($wrapped, $fb);
      stripLeadingNoise($wrapped, $fb);
      sanitizeHtml($wrapped, $fb);
      return qualityGate(rewriteImages($wrapped, $fb, baseUrl, coverImage));
    }
    return { html: '', coverImage };
  }

  // 剪掉容器内的链接密集块（侧栏/相关推荐/站点导航残留）与页脚样板文案
  pruneLinkDenseBlocks($, $content);
  pruneBoilerplate($, $content);
  // 剥离顶部导航栏噪音（登录/注册/购物车/激活卡等混入正文容器的元素）
  stripLeadingNoise($, $content);
  // XSS 清洗：清 on* 属性、javascript: 协议、危险标签
  sanitizeHtml($, $content);

  return qualityGate(rewriteImages($, $content, baseUrl, coverImage));
}

/**
 * 判断一张图是否像"真正的封面/配图"（而非 favicon / 图标 / logo / 占位图 / 装饰线）。
 * 两层规则：
 *  1) URL 尺寸参数（如 ?w=16 / _16x16）→ 任一 < 60px 判定太小
 *  2) URL 路径含站点装饰图特征词（logo / icon / card / subscribe / default 等）→ 不是文章配图
 */
function looksLikeRealImage(src: string): boolean {
  // 1) URL 里带尺寸参数的（如 ?w=16 或 _16x16）直接判定太小
  if (/(?:^|[/=_])(\d{1,3})[x_×](\d{1,3})(?:[/.?]|$)/.test(src)) {
    const w = parseInt(RegExp.$1, 10);
    const h = parseInt(RegExp.$2, 10);
    if ((w > 0 && w < 60) || (h > 0 && h < 60)) return false;
  }

  // 2) 站点装饰图特征词：这些基本是 logo / 占位图 / 订阅图标，不是文章配图
  const DECORATIVE_RE = /(^|\/|[_-])(logo|icon|card|subscribe|banner|head[_\-]?logo|avatar|qr|qrcode|wechat|favicon|small|thumb|mini)[._\-/]/i;
  //    default/defalut 仅当出现在文件名（如 default.jpg），排除 /image/default/ 这类媒体目录误判
  const DEFAULT_FILE_RE = /(default|defalut)\./i;
  if (DECORATIVE_RE.test(src) || DEFAULT_FILE_RE.test(src)) return false;
  return true;
}

/** 图片改写为 /api/img-proxy 代理 + 清理懒加载属性；顺带补封面 */
function rewriteImages(
  $: cheerio.CheerioAPI,
  $content: any,
  baseUrl: string,
  coverImage: string | null
): ExtractedContent {
  $content.find('img').each((_i: number, el: any) => {
    const $img = $(el);
    const src = $img.attr('data-src') || $img.attr('data-original') ||
                $img.attr('data-lazy-src') || $img.attr('src');
    if (!src) { $img.remove(); return; }
    let absoluteUrl: string;
    try { absoluteUrl = new URL(src, baseUrl).href; } catch { $img.remove(); return; }
    if (!/^https?:/.test(absoluteUrl)) { $img.remove(); return; }
    $img.attr('src', encodeImgProxySrc(absoluteUrl));
    $img.removeAttr('data-src');
    $img.removeAttr('data-original');
    $img.removeAttr('data-lazy-src');
    $img.removeAttr('data-lazyload');
    $img.removeAttr('width');
    $img.removeAttr('height');
    if (!coverImage && looksLikeRealImage(absoluteUrl)) coverImage = absoluteUrl;
  });

  const html = ($content.html() || '')
    .replace(/ data-(?:src|original|lazy-src|lazyload)="[^"]*"/g, '');
  return { html, coverImage };
}

/** 从正文 HTML 提取纯文本（搜索/索引/摘要用） */
export function extractPlainText(html: string): string {
  const $ = cheerio.load(html);
  return $.text().replace(/\s+/g, ' ').trim();
}

/**
 * 页面官方摘要（meta description / og:description）。
 * 正文提取失败的 JS 渲染站（sinotf/syblxh 等正文由脚本动态写入，静态抓取
 * 拿不到）常在 meta 里带一句编辑摘要——用它兜底，详情页至少能显示摘要
 * 而不是"暂无正文内容"空白。太短（<20字）或缺失返回 null。
 */
export function extractMetaDescription($: cheerio.CheerioAPI): string | null {
  const desc = $('meta[name="description"]').attr('content')
    || $('meta[property="og:description"]').attr('content')
    || '';
  const cleaned = desc.replace(/\s+/g, ' ').trim();
  return cleaned.length >= 20 ? cleaned : null;
}

/**
 * 质量闸门：剪枝后纯文本过短（快讯页/名单页/JS渲染页），宁缺勿滥 —
 * 返回空让调用方走纯文本降级渲染，避免把导航页脚当正文存库。
 * 有真实内容图的短图文（如公众号海报文）放行。
 */
function qualityGate(result: ExtractedContent): ExtractedContent {
  const text = extractPlainText(result.html);
  const imgCount = (result.html.match(/<img/g) || []).length;
  if (text.length < 100 && imgCount === 0) {
    return { html: '', coverImage: result.coverImage };
  }
  return result;
}
