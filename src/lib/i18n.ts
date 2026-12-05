/**
 * 外文资讯的双语处理口径。
 *
 * 为什么单独成文件：这套「这段文字是不是外文、翻译成什么、拼成什么结构的双语文」的判断，
 * 抓取（决定要不要送翻译）、充实正文（真正翻）、前端（决定怎么排版）三处都要用。
 * 三处各写一遍必然漂移，所以口径只在这里定一次。
 *
 * 站点的定位是中文供应链金融资讯站，但国际保理（FCI）、福费廷（ITFA）、
 * 贸易金融（GTR/TXF/BAFT）的动态对判断跨境业务与监管趋同很有价值，不能缺。
 * 处理原则：标题译成中文当主标题，原文标题留作副行；正文一段原文一段译文对照，
 * 让人既能一眼读懂，又能随时回到原文核对措辞——金融文本里 reverse factoring
 * 和「反向保理」并不总是严丝合缝，保留原文是必要的。
 */

/** 中日韩统一表意文字（含扩展 A、兼容区）。 */
const CJK_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
/** 日文假名。出现假名说明是日文，不是中文。 */
const KANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/;
/** 拉丁字母。 */
const LATIN_RE = /[A-Za-z]/;

/**
 * 这段文字算不算「需要翻译的外文」。
 *
 * 判据不用「有没有中文」，而用「中文字符占比」：中文标题里夹英文缩写很常见
 * （如「中信银行落地首单ＱＦＩＩ」），而被机器截断的中文标题又可能只剩几个符号。
 * 取 30% 作线：低于它就说明主体不是中文。
 */
export function needsTranslation(text: string | null | undefined): boolean {
  const value = (text || '').trim();
  if (value.length < 8) return false;
  const cjk = (value.match(new RegExp(CJK_RE, 'g')) || []).length;
  const kana = (value.match(new RegExp(KANA_RE, 'g')) || []).length;
  const latin = (value.match(new RegExp(LATIN_RE, 'g')) || []).length;
  // 纯数字/符号组成的东西没什么可翻的
  if (latin < 6 && cjk === 0 && kana === 0) return false;
  // 日文必须单独判：日语标题里汉字占比很高（「市場の動向」），按中文占比算会被
  // 当成中文漏掉。中文标题里不会连着出现三个假名，这个下限是安全的。
  if (kana >= 3) return true;
  const ratio = (cjk + kana) / value.length;
  return ratio < 0.3;
}

/**
 * 外文信源清单。带 `intl` 后缀的源，抓到的文章默认走翻译。
 *
 * 只列实际在采的源。BAFT 官网 2026-12-05 起对服务器请求稳定返回 403（Cloudflare），
 * 抓不到列表就不该留在这里——清单一旦与 config/sources.json 脱节，
 * 就会出现「标记为外文源却永远没有文章」和「有文章却没走翻译」两种静默错误。
 */
export const FOREIGN_SOURCE_IDS = new Set([
  'fci-intl',
  'gtr-intl',
  'txf-intl',
  'icc-intl',
]);

/** 这个源是不是外文源。 */
export function isForeignSource(sourceId: string | null | undefined): boolean {
  return !!sourceId && FOREIGN_SOURCE_IDS.has(sourceId);
}

/** 双语正文里标记「原文标题」的 class，前端据此把副行提到 h1 下面。 */
export const ORIGINAL_TITLE_CLASS = 'i18n-original-title';

/** 把 wrapOriginalTitle 转义过的标题还原成纯文本（前端当文本节点渲染）。 */
function unescapeHtml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // &amp; 必须最后换，否则 "&amp;lt;" 会被二次还原成 "<"
    .replace(/&amp;/g, '&');
}

/** 从 content_html 里取出原文标题（如果有），并返回去掉它之后的正文。 */
export function splitOriginalTitle(contentHtml: string | null | undefined): {
  originalTitle: string | null;
  body: string;
} {
  const html = contentHtml || '';
  const re = new RegExp(`<p[^>]*class="[^"]*${ORIGINAL_TITLE_CLASS}[^"]*"[^>]*>([\\s\\S]*?)</p>`, 'i');
  const m = re.exec(html);
  if (!m) return { originalTitle: null, body: html };
  return {
    originalTitle: unescapeHtml(m[1].replace(/<[^>]+>/g, '').trim()),
    body: html.replace(re, ''),
  };
}

/** 把原文标题包成可直接插进正文的标记块。 */
export function wrapOriginalTitle(originalTitle: string): string {
  const safe = originalTitle
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<p class="${ORIGINAL_TITLE_CLASS}" lang="en">${safe}</p>`;
}

/**
 * 把「原文 + 译文」按段落交替拼成双语 HTML。
 *
 * 一段原文一段译文，而不是先整段原文、再整段译文：读的时候视线不用来回跳，
 * 也能立刻发现某一段漏翻了。
 */
export function buildBilingualHtml(
  originalHtml: string,
  translatedParagraphs: string[]
): string {
  const originals = sliceParagraphs(originalHtml);
  const parts: string[] = [];
  const total = Math.max(originals.length, translatedParagraphs.length);
  for (let i = 0; i < total; i++) {
    const source = originals[i];
    const translated = translatedParagraphs[i];
    if (source) {
      parts.push(`<p class="i18n-pair-original" lang="en">${source.markup}</p>`);
    }
    if (translated && translated.trim()) {
      const safe = translated
        .trim()
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      parts.push(`<p class="i18n-pair-translation">${safe}</p>`);
    }
  }
  return parts.join('\n');
}

/**
 * 段落切片：同时保留「用于展示的原始行内标签」和「送去翻译的纯文本」。
 *
 * 为什么要两份：展示时把 <a>/<strong>/<em> 全剥掉，正文里的链接和强调就没了；
 * 而送给模型翻译时又必须给纯文本（带标签它会把标签一起翻坏）。
 * 两份从同一批 <p> 按同一顺序产出，索引天然对齐，译文不会串段。
 */
interface ParagraphSlice {
  /** 段落内部 HTML（保留行内标签），用于展示。 */
  markup: string;
  /** 纯文本，用于翻译输入与长度判定。 */
  text: string;
}

function sliceParagraphs(html: string | null | undefined): ParagraphSlice[] {
  const body = (html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const slices: ParagraphSlice[] = [];
  const pRe = /<p[^>]*>([\s\S]*?)<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(body)) !== null) {
    const markup = m[1].trim();
    if (!markup) continue;
    const text = markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    slices.push({ markup, text });
  }
  if (slices.length === 0) {
    // 没有 p 标签：按换行切纯文本，避免整篇丢掉
    return body
      .replace(/<[^>]+>/g, '\n')
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => ({ markup: s, text: s }));
  }
  return slices.filter((s) => s.text.length >= 20);
}

/**
 * 把 HTML 拆成纯文本段落数组。
 *
 * 只认 <p>：这些外文站的正文基本都用 p 排，用 div 兜底会把版式块当正文段落。
 * 少于 20 个字符的段落（日期、署名、图片说明）直接丢掉，不值得翻。
 */
export function splitParagraphs(html: string | null | undefined): string[] {
  return sliceParagraphs(html).map((s) => s.text);
}

/**
 * 双语对照后的纯文本，供全文检索与 LLM 评分使用。
 *
 * 入参是 splitParagraphs 的结果，不是 extractPlainText 的整段文本：后者把
 * 所有空白压成一个空格，段落边界全丢了，再按段落配对必然错位。
 */
export function buildBilingualText(
  originalParagraphs: string[],
  translatedParagraphs: string[]
): string {
  const parts: string[] = [];
  const total = Math.max(originalParagraphs.length, translatedParagraphs.length);
  for (let i = 0; i < total; i++) {
    if (originalParagraphs[i]?.trim()) parts.push(originalParagraphs[i].trim());
    if (translatedParagraphs[i]?.trim()) parts.push(translatedParagraphs[i].trim());
  }
  return parts.join('\n\n');
}
