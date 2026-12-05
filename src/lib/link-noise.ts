/**
 * 列表页里的「非文章链接」规则。
 *
 * 单独抽出来的原因：这批规则决定「什么算一条文章」，一条正则写错就会
 * 悄悄少收几个月的稿子，或者把导航文字当新闻发出去，而这两件事都不会报错。
 * 放进 lib 之后可以在 tests/link-noise 里用真实标题样本逐条验证。
 *
 * 2026-12-05 修的一处误杀：原来导航词用的是未锚定的 /登录|注册|首页|…/，
 * 于是《警惕假冒银行「扫码登录」骗局》《电子营业执照登录指南》这类真稿
 * 全被判成导航。导航文案的特征是「整条标题就是个导航词」，不是「标题里含登录」。
 * 现在改成整串匹配（允许用 | / 、 · 之类分隔符连写），并且只比标题、不比 URL。
 */

export const MIN_TITLE_LEN = 6;
export const MAX_TITLE_LEN = 200;

/** 站点通用导航词。整条标题只由这些词组成（允许分隔符）才算导航。 */
const NAV_WORD =
  '登录|注册|首页|关于我们|联系我们|版权声明|版权|隐私政策|隐私|免责声明|免责|网站地图|友情链接|返回顶部|more|更多|加入我们|投稿|用户登录|会员登录|立即登录|注册登录';

const NAV_ONLY_RE = new RegExp(`^(?:\\s*(?:${NAV_WORD})\\s*[|｜/、,，·\\-—]*)+$`, 'i');

/** 链接层面的噪声：伪协议、锚点、资源文件。 */
const HREF_NOISE: readonly RegExp[] = [
  /javascript:void/i,
  /^#$|^javaScript:/i,
  /\.(jpg|jpeg|png|gif|webp|svg|css|js|pdf|zip|rar|doc|docx|xls|xlsx)$/i,
];

/** 标题层面的噪声：模板占位符、纯栏目名。 */
const TITLE_NOISE: readonly RegExp[] = [
  // 前端模板渲染的站点（大汉 JCMS 等）会在 HTML 里留下没被替换的
  // {{title}} / {{formatDate pubDate 'MM'}}，长度够、路径也像文章。
  /\{\{[^}]*\}\}/,
  // 栏目导航文案。「信息公开报表 / 信息公开年报」在多个政府站反复出现，
  // 长度和链接形态与文章无异，靠长度和路径规则拦不住。
  /^(信息公开|政府信息公开|信息公开指南|信息公开目录|信息公开年报|信息公开报表|政府信息公开年报|网站工作年度报表|网站年度报表)$/,
  // mp.weixin.qq.com 首页未登录时只回这几条，公众号源一旦被误启用就会收进来。
  /^(找回账号或密码|找回密码|重置密码|小程序开发文档|扫码登录)$/,
];

/**
 * 跨域的中央时政要闻。
 *
 * 政府站首页几乎都挂一个「国务院信息 / 时政要闻」转载块，条目多、链接规整、
 * 标题长度也合适，通用提取器很容易把它当成正文列表选走——商务部就这么交了
 * 50 条「习近平同…会谈」，四川省地方金融管理局也交了一半。
 *
 * 只在「链接所在域 ≠ 信源所在域」时才拦：万一哪个源本身就是 gov.cn 要闻页，
 * 不能把它的全部内容判成噪声。
 */
const CROSS_HOST_BULLETIN: readonly RegExp[] = [
  /^https?:\/\/(?:www\.)?gov\.cn\/(?:yaowen|xinwen)\//i,
];

function hostOf(url: string): string {
  const matched = /^https?:\/\/([^/?#]+)/i.exec(url || '');
  return matched ? matched[1].toLowerCase() : '';
}

function toAbsoluteUrl(link: string, base: string): string {
  if (/^https?:\/\//i.test(link)) return link;
  if (!base) return link;
  try {
    return new URL(link, base).href;
  } catch {
    return link;
  }
}

/** 命中任意一条噪声规则（标题或链接）。 */
export function matchesNoisePattern(title: string, href: string, sourceUrl?: string): boolean {
  return noisePatternSource(title, href, sourceUrl) !== null;
}

/** 命中的那条规则源文本，排查误杀时用得着。 */
export function noisePatternSource(title: string, href: string, sourceUrl?: string): string | null {
  const text = title || '';
  const link = href || '';
  if (NAV_ONLY_RE.test(text)) return NAV_ONLY_RE.source;
  for (const pattern of TITLE_NOISE) {
    if (pattern.test(text)) return pattern.source;
  }
  for (const pattern of HREF_NOISE) {
    if (pattern.test(link)) return pattern.source;
  }
  if (sourceUrl) {
    const sourceHost = hostOf(sourceUrl);
    const absolute = toAbsoluteUrl(link, sourceUrl);
    if (sourceHost && hostOf(absolute) && hostOf(absolute) !== sourceHost) {
      for (const pattern of CROSS_HOST_BULLETIN) {
        if (pattern.test(absolute)) return pattern.source;
      }
    }
  }
  return null;
}
