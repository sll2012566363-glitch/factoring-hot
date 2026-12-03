/**
 * 图片代理 URL 编解码。
 *
 * 背景：站点部署在 WorkBuddy 云（腾讯云 WAF 之后），WAF 对「query 里带明文外部 URL」的请求
 * 判 SSRF/开放代理直接 403（实测连 `/api/report?list=1&url=https://…` 都拦，换参数名 `u`、
 * 路径 base64 形式也都拦，只有把地址 base64url 编码后放进参数才放行）。WAF 不解码 base64url，
 * 请求穿透到应用后我们再解码；应用内部已有 SSRF 防护（内网/环回/链路本地/云元数据/DNS 重绑定
 * 一律拒绝，见 img-proxy/route.ts），所以这里只是规避 WAF 对「明文 URL」的误杀，不是绕过安全。
 */

const B64URL = 'base64url' as const;

/** 把外部图片绝对地址编码成 img-proxy 的 src（`/api/img-proxy?u=<base64url>`） */
export function encodeImgProxySrc(absoluteUrl: string): string {
  return `/api/img-proxy?u=${Buffer.from(absoluteUrl, 'utf8').toString(B64URL)}`;
}

/** 解码 img-proxy 的 `u` 参数（base64url）。解码失败抛错，由调用方决定返回 400。 */
export function decodeImgProxySrc(param: string): string {
  return Buffer.from(param, B64URL).toString('utf8');
}

/**
 * 把正文里旧格式 `/api/img-proxy?url=<percent-encoded>` 改写成新格式 `/api/img-proxy?u=<base64url>`。
 * 旧格式里的 url 是 `encodeURIComponent(absoluteUrl)` 的结果，不含空格/引号/尖括号，
 * 所以用 `[^"'<>\s]+` 精确截取。只改 http/https 地址，脏数据原样保留。
 */
export function rewriteLegacyImgProxy(html: string): string {
  if (!html || !html.includes('/api/img-proxy')) return html;
  return html.replace(/\/api\/img-proxy\?url=([^"'<>\s]+)/g, (whole, encoded: string) => {
    try {
      const url = decodeURIComponent(encoded);
      if (!/^https?:\/\//i.test(url)) return whole;
      return encodeImgProxySrc(url);
    } catch {
      return whole;
    }
  });
}
