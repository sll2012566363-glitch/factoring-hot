import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { lookupApiKey, callerBucket } from '../src/lib/api-key-verify';
import { generateApiKey } from '../src/lib/api-keys';

// 注意要按请求的 size 返回：忽略 size 会让前缀变成 16 字节，格式校验直接不过
const VALID_KEY = generateApiKey((size) => Buffer.alloc(size, 0x5a)).key;

function request(headers: Record<string, string> = {}): NextRequest {
  return new NextRequest('https://example.com/api/v1/items', { headers });
}

type FetchCall = { url: string; body: string };

/** 造一个假的 fetch：按 case 返回、记录调用次数。 */
function fakeFetch(handler: (body: string) => { ok?: boolean; status?: number; json?: unknown } | Error) {
  const calls: FetchCall[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: String(init?.body ?? '') });
    const result = handler(String(init?.body ?? ''));
    if (result instanceof Error) throw result;
    return {
      ok: result.ok ?? true,
      status: result.status ?? 200,
      json: async () => result.json,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('lookupApiKey · 没有 key 的情况', () => {
  it('没带任何 key → none，且不查库', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request(), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'none');
    assert.equal(calls.length, 0, '匿名请求不该产生任何云库查询');
  });

  it('空 Authorization 头也不当成 key', async () => {
    const { impl } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ authorization: 'Bearer ' }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'none');
  });
});

describe('lookupApiKey · env 主密钥', () => {
  it('与 API_KEY 一致 → master', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ authorization: 'Bearer master-secret' }), {
      fetchImpl: impl,
      env: { API_KEY: 'master-secret' },
    });
    assert.equal(result.outcome, 'master');
    assert.equal(calls.length, 0, '主密钥不该去查库');
  });

  it('长度不同不算匹配（timingSafeEqual 会抛，必须先比长度）', async () => {
    const { impl } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ authorization: 'Bearer short' }), {
      fetchImpl: impl,
      env: { API_KEY: 'a-much-longer-master-secret' },
    });
    assert.notEqual(result.outcome, 'master');
  });

  it('没配 API_KEY 时不会把任何长串当主密钥', async () => {
    const { impl } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ authorization: 'Bearer anything' }), {
      fetchImpl: impl,
      env: {},
    });
    // 非 bhk_ 前缀的 header 值一律当「没带 key」（见 sharecode 注入场景），
    // 自然也不可能被误判成主密钥。
    assert.equal(result.outcome, 'none');
  });
});

describe('lookupApiKey · 格式不对', () => {
  it('bhk_ 前缀但格式不对 → invalid，一次库都不查', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ 'x-api-key': 'bhk_badformat' }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'invalid');
    assert.equal(calls.length, 0, '垃圾字符串不该消耗一次云库查询');
  });
});

describe('lookupApiKey · 网关 sharecode 注入', () => {
  it('非 bhk_ 前缀的 x-api-key（sharecode）当没带 key，不误报 invalid', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ 'x-api-key': 'TBE5HLSLE2' }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'none');
    assert.equal(calls.length, 0, 'sharecode 不该触发云库查询');
  });

  it('非 bhk_ 前缀的 Authorization 也当没带 key', async () => {
    const { impl, calls } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ authorization: 'TBE5HLSLE2' }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'none');
    assert.equal(calls.length, 0);
  });
});

describe('lookupApiKey · 查库结果', () => {
  it('库里没有这行 → rejected', async () => {
    const { impl } = fakeFetch(() => ({ json: [] }));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'rejected');
  });

  it('查到了 → verified，带 scopes 与额度', async () => {
    const { impl, calls } = fakeFetch(() => ({
      json: [{ id: 7, label: '抓取管线', scopes: ['read', 'write'], rate_limit: 300 }],
    }));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'verified');
    if (result.outcome !== 'verified') return;
    assert.equal(result.id, 7);
    assert.equal(result.label, '抓取管线');
    assert.deepEqual(result.scopes, ['read', 'write']);
    assert.equal(result.limit, 300);
    // 送出去的是哈希，明文绝不出网
    assert.ok(calls[0].body.includes('p_hash'));
    assert.ok(!calls[0].body.includes(VALID_KEY), '明文 key 不能被发到服务端');
  });

  it('scopes 里的杂项被过滤，只留 read/write', async () => {
    const { impl } = fakeFetch(() => ({ json: [{ id: 1, label: 'x', scopes: ['read', 'admin', 42], rate_limit: null }] }));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'verified');
    if (result.outcome !== 'verified') return;
    assert.deepEqual(result.scopes, ['read']);
    assert.equal(result.limit, null);
  });

  it('库里返回的不是数组（例如错误体）→ unavailable，不能当成「存在」', async () => {
    const { impl } = fakeFetch(() => ({ json: { message: 'boom' } }));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'unavailable');
  });

  it('云库 5xx → unavailable', async () => {
    const { impl } = fakeFetch(() => ({ ok: false, status: 500, json: null }));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'unavailable');
  });

  it('网络异常 → unavailable（不是 invalid，也不是 rejected）', async () => {
    const { impl } = fakeFetch(() => new Error('ECONNRESET'));
    const result = await lookupApiKey(request({ 'x-api-key': VALID_KEY }), { fetchImpl: impl, env: {} });
    assert.equal(result.outcome, 'unavailable');
  });
});

describe('callerBucket', () => {
  it('匿名按 IP 记账，额度为 null（用范围默认）', () => {
    assert.deepEqual(callerBucket({ outcome: 'none' }, '1.2.3.4'), { identity: '1.2.3.4', limit: null });
  });

  it('主密钥单独一个桶，额度顶格', () => {
    const bucket = callerBucket({ outcome: 'master' }, '1.2.3.4');
    assert.equal(bucket.identity, 'master');
    assert.equal(bucket.limit, 600);
  });

  it('具名 key 各记各的，额度取该 key 的配置', () => {
    const bucket = callerBucket(
      { outcome: 'verified', id: 9, label: 'x', scopes: ['read'], limit: 120 },
      '1.2.3.4'
    );
    assert.equal(bucket.identity, 'key-9');
    assert.equal(bucket.limit, 120);
  });

  it('同一 IP 用不同 key，彼此不共用额度', () => {
    const a = callerBucket({ outcome: 'verified', id: 1, label: 'a', scopes: ['read'], limit: null }, '1.2.3.4');
    const b = callerBucket({ outcome: 'verified', id: 2, label: 'b', scopes: ['read'], limit: null }, '1.2.3.4');
    assert.notEqual(a.identity, b.identity);
  });

  it('无法判定身份（unavailable）时退回 IP 桶，额度用范围默认', () => {
    assert.deepEqual(callerBucket({ outcome: 'unavailable' }, '1.2.3.4'), { identity: '1.2.3.4', limit: null });
  });
});
