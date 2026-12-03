import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { generateApiKey } from '../src/lib/api-keys';
import {
  DEFAULT_LIMITS,
  checkRateLimit,
  clampLimit,
  isOverLimit,
  rateLimitKey,
  rateLimitPayload,
  resolveRateLimits,
  windowStartOf,
} from '../src/lib/rate-limit';

describe('clampLimit', () => {
  it('正常数值原样通过', () => {
    assert.equal(clampLimit('120', 60), 120);
    assert.equal(clampLimit(30, 60), 30);
  });

  it('配了但太小就抬到下限 10：再低就误伤正常浏览了', () => {
    assert.equal(clampLimit('1', 60), 10);
    assert.equal(clampLimit('9', 60), 10);
  });

  it('0 与空串一样当「没配」，回落到默认值——0 次/分钟不是个有意义的配置', () => {
    assert.equal(clampLimit(0, 60), 60);
    assert.equal(clampLimit('0', 60), 60);
  });

  it('高于上限压到 600', () => {
    assert.equal(clampLimit('999999', 60), 600);
  });

  it('空串与缺省回落到默认值，而不是被当成 0 压到下限', () => {
    // Number('') === 0，若直接 >= MIN 判断就会把额度悄悄压到 10
    assert.equal(clampLimit('', 60), 60);
    assert.equal(clampLimit(undefined, 60), 60);
  });

  it('非数字回落到默认值', () => {
    assert.equal(clampLimit('abc', 120), 120);
    assert.equal(clampLimit('NaN', 120), 120);
  });

  it('小数取整，避免出现 60.5 次这种不可比的额度', () => {
    assert.equal(clampLimit('60.6', 60), 61);
  });
});

describe('resolveRateLimits', () => {
  it('没配 env 时用默认值', () => {
    assert.deepEqual(resolveRateLimits({}), DEFAULT_LIMITS);
  });

  it('各范围各读各的 env，互不影响', () => {
    const limits = resolveRateLimits({
      PUBLIC_API_RATE_LIMIT: '30',
      PUBLIC_FEED_RATE_LIMIT: '90',
      PUBLIC_IMG_PROXY_RATE_LIMIT: '300',
    });
    assert.equal(limits.api, 30);
    assert.equal(limits.feed, 90);
    assert.equal(limits.proxy, 300);
    // 后台两份预算没配，必须保持默认，不能被公开接口的 env 带跑
    assert.equal(limits.admin, DEFAULT_LIMITS.admin);
    assert.equal(limits['admin-test'], DEFAULT_LIMITS['admin-test']);
  });

  it('后台测试接口的默认额度最紧——它是唯一会真实花钱的接口', () => {
    assert.ok(DEFAULT_LIMITS['admin-test'] < DEFAULT_LIMITS.api);
    assert.equal(DEFAULT_LIMITS['admin-test'], 5);
  });

  it('后台与公开接口分桶，互不占用额度', () => {
    assert.notEqual(rateLimitKey('admin', '1.1.1.1', 0), rateLimitKey('api', '1.1.1.1', 0));
  });

  it('只配一个时其余仍走默认值', () => {
    const limits = resolveRateLimits({ PUBLIC_FEED_RATE_LIMIT: '200' });
    assert.equal(limits.feed, 200);
    assert.equal(limits.api, DEFAULT_LIMITS.api);
    assert.equal(limits.proxy, DEFAULT_LIMITS.proxy);
  });

  it('feed 的默认额度比 api 宽——阅读器会一次把几个 feed 一起拉走', () => {
    assert.ok(DEFAULT_LIMITS.feed > DEFAULT_LIMITS.api);
  });

  it('proxy 的默认额度最宽——一篇文章页就要十几张图', () => {
    assert.ok(DEFAULT_LIMITS.proxy > DEFAULT_LIMITS.feed);
  });
});

describe('windowStartOf', () => {
  it('对齐到整分钟', () => {
    assert.equal(windowStartOf(0), 0);
    assert.equal(windowStartOf(59_999), 0);
    assert.equal(windowStartOf(60_000), 60_000);
    assert.equal(windowStartOf(125_000), 120_000);
  });

  it('同一分钟内的不同时刻落在同一个窗口，跨分钟就换窗口', () => {
    const base = 1_700_000_040_000; // 取自整分钟，否则「同窗口」的前提就不成立
    assert.equal(windowStartOf(base), windowStartOf(base + 59_000));
    assert.notEqual(windowStartOf(base), windowStartOf(base + 61_000));
  });
});

describe('rateLimitKey', () => {
  it('范围进键——不分开就会让看图耗掉查接口的额度', () => {
    assert.notEqual(rateLimitKey('api', '1.2.3.4', 0), rateLimitKey('feed', '1.2.3.4', 0));
  });

  it('IP 进键', () => {
    assert.notEqual(rateLimitKey('api', '1.2.3.4', 0), rateLimitKey('api', '5.6.7.8', 0));
  });

  it('同窗口同 IP 同范围 → 同一个键（这就是计数能累加的原因）', () => {
    assert.equal(rateLimitKey('feed', '1.2.3.4', 10_000), rateLimitKey('feed', '1.2.3.4', 59_000));
  });

  it('跨窗口换键，旧窗口自然失效，不用另做清理', () => {
    assert.notEqual(rateLimitKey('feed', '1.2.3.4', 10_000), rateLimitKey('feed', '1.2.3.4', 61_000));
  });
});

describe('isOverLimit', () => {
  it('第 limit 次仍然放行，第 limit+1 次才拦', () => {
    assert.equal(isOverLimit(60, 60), false);
    assert.equal(isOverLimit(61, 60), true);
  });
});

describe('rateLimitPayload', () => {
  it('说清哪个预算超了、额度多少', () => {
    const payload = rateLimitPayload('feed', 120);
    assert.equal(payload.scope, 'feed');
    assert.equal(payload.limit, 120);
    assert.match(payload.error, /120/);
    assert.match(payload.error, /feed/);
  });
});

describe('checkRateLimit（跑真实计数器）', () => {
  function requestFrom(ip: string): NextRequest {
    return new NextRequest('https://example.com/feed.xml', {
      headers: { 'x-forwarded-for': ip },
    });
  }

  it('api 额度用完就被拦，且 429 带 Retry-After 与额度信息', async () => {
    const ip = '203.0.113.10';
    const limit = DEFAULT_LIMITS.api;
    for (let i = 0; i < limit; i++) {
      assert.equal(await checkRateLimit(requestFrom(ip)), null, `第 ${i + 1} 次不该被拦`);
    }
    const blocked = await checkRateLimit(requestFrom(ip));
    assert.ok(blocked, '超限必须返回响应');
    assert.equal(blocked!.status, 429);
    assert.equal(blocked!.headers.get('Retry-After'), '60');
    assert.equal(blocked!.headers.get('X-RateLimit-Limit'), String(limit));
    assert.equal(blocked!.headers.get('X-RateLimit-Scope'), 'api');
  });

  it('不同范围各记各的账：api 打满了，feed 照样能取', async () => {
    const ip = '203.0.113.11';
    for (let i = 0; i < DEFAULT_LIMITS.api + 1; i++) await checkRateLimit(requestFrom(ip));
    assert.ok(await checkRateLimit(requestFrom(ip)), 'api 该被拦');
    assert.equal(await checkRateLimit(requestFrom(ip), { scope: 'feed' }), null, 'feed 不该受牵连');
  });

  it('不同 IP 互不影响', async () => {
    const noisy = '203.0.113.12';
    while (await checkRateLimit(requestFrom(noisy)) === null) { /* 打满 */ }
    assert.equal(await checkRateLimit(requestFrom('203.0.113.13')), null);
  });

  it('没有 x-forwarded-for 时归到 unknown，不会因为拿不到 IP 就放行', async () => {
    const bare = () => new NextRequest('https://example.com/api/v1/items');
    // 上一个用例可能已经把 unknown 打了一部分，这里只断言「最终会被拦」
    let blocked = null;
    for (let i = 0; i < DEFAULT_LIMITS.api + 1 && !blocked; i++) {
      blocked = await checkRateLimit(bare());
    }
    assert.ok(blocked, '拿不到 IP 也必须计入同一个桶，不能变成无限额');
  });
});

describe('checkRateLimit · 带 key 的请求', () => {
  function requestFrom(ip: string, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest('https://example.com/api/v1/items', {
      headers: { 'x-forwarded-for': ip, ...headers },
    });
  }

  const VALID_KEY = generateApiKey((size) => Buffer.alloc(size, 0x33)).key;

  /** 把云库校验压成固定结果，避免测试出网。 */
  async function withFetch<T>(
    row: unknown[] | null,
    run: () => Promise<T>,
    onCall?: () => void
  ): Promise<T> {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      onCall?.();
      if (row === null) throw new Error('ECONNRESET');
      return { ok: true, status: 200, json: async () => row } as unknown as Response;
    }) as unknown as typeof fetch;
    try {
      return await run();
    } finally {
      globalThis.fetch = original;
    }
  }

  it('有效 key 用自己那份额度，且不占同 IP 的匿名额度', async () => {
    const ip = '198.51.100.21';
    await withFetch([{ id: 5, label: '客户端', scopes: ['read'], rate_limit: 10 }], async () => {
      for (let i = 0; i < 10; i++) {
        assert.equal(await checkRateLimit(requestFrom(ip, { 'x-api-key': VALID_KEY })), null, `第 ${i + 1} 次不该被拦`);
      }
      const blocked = await checkRateLimit(requestFrom(ip, { 'x-api-key': VALID_KEY }));
      assert.equal(blocked?.status, 429);
      // 同一个 IP 不带 key，走的是另一本账，不该被殃及
      assert.equal(await checkRateLimit(requestFrom(ip)), null);
    });
  });

  it('两把不同的 key 各记各的账', async () => {
    const ip = '198.51.100.22';
    let id = 1;
    // 每次校验换一个 id，模拟两把不同的 key
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      const current = id;
      id = id === 1 ? 2 : 1;
      return {
        ok: true,
        status: 200,
        json: async () => [{ id: current, label: `k${current}`, scopes: ['read'], rate_limit: 10 }],
      } as unknown as Response;
    }) as unknown as typeof fetch;
    try {
      for (let i = 0; i < 10; i++) {
        await checkRateLimit(requestFrom(ip, { 'x-api-key': VALID_KEY }));
        await checkRateLimit(requestFrom(ip, { 'x-api-key': VALID_KEY }));
      }
      // 两本账都各自打满，各自被拦
      assert.equal((await checkRateLimit(requestFrom(ip, { 'x-api-key': VALID_KEY })))?.status, 429);
    } finally {
      globalThis.fetch = original;
    }
  });

  it('只有 write 权限的 key 打读接口 → 403，不是 429', async () => {
    await withFetch([{ id: 9, label: '写入方', scopes: ['write'], rate_limit: null }], async () => {
      const response = await checkRateLimit(requestFrom('198.51.100.23', { 'x-api-key': VALID_KEY }));
      assert.equal(response?.status, 403);
    });
  });

  it('bhk_ 前缀但格式不对 → 401，且不去查库', async () => {
    let called = 0;
    await withFetch([], async () => {
      const response = await checkRateLimit(requestFrom('198.51.100.24', { 'x-api-key': 'bhk_garbage' }));
      assert.equal(response?.status, 401);
    }, () => { called += 1; });
    assert.equal(called, 0, '格式不对时不该消耗一次云库查询');
  });

  it('非 bhk_ 前缀（网关 sharecode 注入）→ 当匿名放行，不误报 401', async () => {
    let called = 0;
    await withFetch([], async () => {
      const response = await checkRateLimit(requestFrom('198.51.100.27', { 'x-api-key': 'TBE5HLSLE2' }));
      assert.equal(response, null);
    }, () => { called += 1; });
    assert.equal(called, 0, 'sharecode 不该触发云库查询');
  });

  it('库里查不到（已吊销/不存在）→ 401', async () => {
    await withFetch([], async () => {
      const response = await checkRateLimit(requestFrom('198.51.100.25', { 'x-api-key': VALID_KEY }));
      assert.equal(response?.status, 401);
    });
  });

  it('云库查不通时退回匿名（fail-open）：读接口照常放行，不因为抖动拦住所有人', async () => {
    await withFetch(null, async () => {
      assert.equal(await checkRateLimit(requestFrom('198.51.100.26', { 'x-api-key': VALID_KEY })), null);
    });
  });
});
