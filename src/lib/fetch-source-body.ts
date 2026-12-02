/**
 * Sources whose article pages are only client-side shells. Their own public
 * page scripts disclose these JSON endpoints; retrieve the same article HTML
 * server-side so detail pages can retain body text and images.
 */
export async function fetchSourceBody(url: string): Promise<string | null> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }

  try {
    if (parsed.hostname.endsWith('dahecube.com')) {
      const artid = parsed.searchParams.get('artid');
      if (!artid) return null;
      const response = await fetch('https://app.dahecube.com/napi/news/pc/artinfo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Origin': 'https://www.dahecube.com',
          'Referer': 'https://www.dahecube.com/',
          'User-Agent': 'Mozilla/5.0 (compatible; FactoringHot/1.0)',
        },
        body: JSON.stringify({ artid }),
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json() as { code?: number; data?: { content?: string } };
      return response.ok && payload.code === 0 && payload.data?.content ? payload.data.content : null;
    }

    // 金融监管总局详情页是客户端模板渲染的：静态 HTML 里塞的是
    // `发布时间：{{data.publishDate|dateFormat2}}` 这类 artTemplate 占位符，
    // 直接抓会把模板当正文入库（首页头条曾因此显示一串 {{data.xxx}}）。
    // 页面自己调的 SelectByDocId 接口返回 data.docClob 才是真正文。
    if (parsed.hostname === 'www.nfra.gov.cn' || parsed.hostname === 'nfra.gov.cn') {
      const docId = parsed.searchParams.get('docId');
      if (!docId || !/^\d+$/.test(docId)) return null;
      const response = await fetch(
        `https://www.nfra.gov.cn/cn/static/data/DocInfo/SelectByDocId/data_docId=${docId}.json`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; FactoringHot/1.0)',
            'Referer': parsed.toString(),
            'Accept': 'application/json, text/plain, */*',
          },
          signal: AbortSignal.timeout(15000),
        },
      );
      if (!response.ok) return null;
      const payload = await response.json() as { rptCode?: number; data?: { docClob?: string } };
      const clob = payload?.data?.docClob;
      return typeof clob === 'string' && clob.length > 100 ? clob : null;
    }

    if (parsed.hostname === 'www.szsyblxh.org.cn' || parsed.hostname === 'szsyblxh.org.cn') {
      const newsid = parsed.searchParams.get('newsid');
      if (!newsid) return null;
      const endpoint = new URL('https://s143js.nicebox.cn/sysTools.php');
      endpoint.search = new URLSearchParams({
        mod: 'viewsConn', rtype: 'json', idweb: '58963',
        viewid: 'newsDetail_style_01_1746604478645', name: 'newsDetail', style: 'style_01',
        langid: '0', pageid: '875615', viewCtrl: 'newsDetail', isfb: '1', newsid,
      }).toString();
      const response = await fetch(endpoint, {
        headers: { 'Referer': parsed.origin + '/', 'User-Agent': 'Mozilla/5.0 (compatible; FactoringHot/1.0)' },
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json() as { html?: string };
      return response.ok && payload.html ? payload.html : null;
    }

    if (parsed.hostname === 'www.syblxh.org.cn' || parsed.hostname === 'syblxh.org.cn') {
      const newsid = parsed.searchParams.get('newsid');
      const pageid = parsed.pathname.match(/\/(\d+)-\d+\.html$/)?.[1];
      if (!newsid || !pageid) return null;
      const endpoint = new URL('https://s143js.nicebox.cn/sysTools.php');
      endpoint.search = new URLSearchParams({
        mod: 'viewsConn', rtype: 'json', idweb: '63623',
        viewid: 'newsDetail_style_01_1506318095542', name: 'newsDetail', style: 'style_01',
        langid: '0', pageid, viewCtrl: 'newsDetail', isfb: '1', newsid,
      }).toString();
      const response = await fetch(endpoint, {
        headers: { 'Referer': parsed.origin + '/', 'User-Agent': 'Mozilla/5.0 (compatible; FactoringHot/1.0)' },
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json() as { html?: string };
      return response.ok && payload.html ? payload.html : null;
    }
  } catch {
    // Source-specific extraction is an optional enhancement; generic parsing follows.
  }
  return null;
}
