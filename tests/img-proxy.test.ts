import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { encodeImgProxySrc, decodeImgProxySrc, rewriteLegacyImgProxy } from '../src/lib/img-proxy';

describe('encodeImgProxySrc / decodeImgProxySrc', () => {
  it('编码后不带明文 URL（WAF 不识别），解码可还原', () => {
    const url = 'https://mmbiz.qpic.cn/mmbiz_jpg/abc/640?wx_fmt=jpeg';
    const src = encodeImgProxySrc(url);
    // 关键：src 里不能出现 http:// 或 https:// 明文，也不能含 base64 的 +/=（URL 安全）
    assert.ok(src.startsWith('/api/img-proxy?u='));
    assert.ok(!/https?:\/\//.test(src));
    assert.ok(!/[+/=]/.test(src.split('?u=')[1] || ''));
    assert.equal(decodeImgProxySrc(src.split('?u=')[1]!), url);
  });

  it('中文/特殊字符 URL 往返一致', () => {
    const url = 'https://example.com/图 片.jpg?a=1&b=2';
    const src = encodeImgProxySrc(url);
    assert.equal(decodeImgProxySrc(src.split('?u=')[1]!), url);
  });

  it('空串往返', () => {
    assert.equal(decodeImgProxySrc(encodeImgProxySrc('').split('?u=')[1]!), '');
  });
});

describe('rewriteLegacyImgProxy', () => {
  it('把旧 url= 格式改写成 u= base64url 格式', () => {
    const url = 'https://mmbiz.qpic.cn/mmbiz/a.jpg';
    const old = `/api/img-proxy?url=${encodeURIComponent(url)}`;
    const html = `<p><img src="${old}" data-src="x"/></p>`;
    const out = rewriteLegacyImgProxy(html);
    assert.ok(!out.includes('img-proxy?url='));
    assert.ok(out.includes('/api/img-proxy?u='));
    // 解码后能还原原始图片地址
    const u = out.match(/\?u=([^"']+)/)![1];
    assert.equal(decodeImgProxySrc(u), url);
  });

  it('多个图片全部改写，且非图片 URL 保留', () => {
    const a = 'https://a.com/1.jpg';
    const b = 'https://b.com/2.png?x=1';
    const html = `<img src="/api/img-proxy?url=${encodeURIComponent(a)}"><img src="/api/img-proxy?url=${encodeURIComponent(b)}"><a href="https://keep.me">x</a>`;
    const out = rewriteLegacyImgProxy(html);
    assert.equal((out.match(/\/api\/img-proxy\?u=/g) || []).length, 2);
    assert.ok(!out.includes('img-proxy?url='));
    assert.ok(out.includes('https://keep.me'));
  });

  it('无 img-proxy 的 HTML 原样返回', () => {
    const html = '<p>正常正文</p>';
    assert.equal(rewriteLegacyImgProxy(html), html);
  });

  it('非法 percent 编码原样保留，不抛错', () => {
    const html = '<img src="/api/img-proxy?url=%E0%A4%A"/>';
    assert.equal(rewriteLegacyImgProxy(html), html);
  });

  it('非 http(s) 的 url 不改写（脏数据）', () => {
    const html = `<img src="/api/img-proxy?url=${encodeURIComponent('javascript:alert(1)')}"/>`;
    assert.equal(rewriteLegacyImgProxy(html), html);
  });

  it('已是新格式的内容不受影响（幂等）', () => {
    const src = encodeImgProxySrc('https://a.com/1.jpg');
    const html = `<img src="${src}"/>`;
    assert.equal(rewriteLegacyImgProxy(html), html);
  });
});
