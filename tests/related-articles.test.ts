import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRelatedArticles, RELATED_LIMIT } from '../src/lib/related-articles';

/**
 * 相关阅读取数的降级逻辑：
 * 同事件优先 → 不足补同栏目 → 去重 → 任何一轮失败都不抛错。
 * 用 thenable builder 模拟 supabase 的链式查询，只记录筛选条件。
 */

type Row = {
  id: string;
  title?: string;
  source_name?: string;
  category?: string;
  pub_date?: string;
};

type Reply = { data: Row[] | null; error: { message: string } | null };

function mockClient(
  responder: (filters: Record<string, string>) => Reply,
  calls: Record<string, string>[] = []
) {
  const builder = (): any => {
    const filters: Record<string, string> = {};
    const chain: any = {
      select: () => chain,
      eq: (col: string, val: string) => {
        filters[col] = val;
        return chain;
      },
      neq: () => chain,
      order: () => chain,
      limit: () => chain,
      then: (resolve: (v: Reply) => unknown) => {
        calls.push({ ...filters });
        return Promise.resolve(resolve(responder(filters)));
      },
    };
    return chain;
  };
  return { from: () => builder() } as any;
}

const row = (id: string, extra: Partial<Row> = {}): Row => ({
  id,
  title: `标题 ${id}`,
  source_name: `信源 ${id}`,
  category: 'regulatory',
  pub_date: '2026-12-01T00:00:00Z',
  ...extra,
});

const CURRENT = { id: 'self', event_id: 'evt-1', category: 'regulatory' };

test('同事件够数时不再查同栏目', async () => {
  const calls: Record<string, string>[] = [];
  const client = mockClient((f) => {
    if (f.event_id) return { data: [row('a'), row('b'), row('c')], error: null };
    return { data: [row('z')], error: null };
  }, calls);

  const got = await fetchRelatedArticles(client, CURRENT);
  assert.deepEqual(got.map((r) => r.id), ['a', 'b', 'c']);
  assert.equal(calls.length, 1, '够数就该只发一次查询');
});

test('同事件不足 3 条时补同栏目，且不超过上限', async () => {
  const client = mockClient((f) => {
    if (f.event_id) return { data: [row('a')], error: null };
    return { data: [row('b'), row('c'), row('d')], error: null };
  });

  const got = await fetchRelatedArticles(client, CURRENT);
  assert.equal(got.length, RELATED_LIMIT);
  assert.deepEqual(got.map((r) => r.id), ['a', 'b', 'c']);
});

test('同栏目结果里出现本文或重复项时会被剔除', async () => {
  const client = mockClient((f) => {
    if (f.event_id) return { data: [], error: null };
    return { data: [row('self'), row('b'), row('b'), row('c')], error: null };
  });

  const got = await fetchRelatedArticles(client, CURRENT);
  assert.deepEqual(got.map((r) => r.id), ['b', 'c']);
});

test('同事件查询报错时降级到同栏目而不是抛错', async () => {
  const client = mockClient((f) => {
    if (f.event_id) return { data: null, error: { message: 'boom' } };
    return { data: [row('b')], error: null };
  });

  const got = await fetchRelatedArticles(client, CURRENT);
  assert.deepEqual(got.map((r) => r.id), ['b']);
});

test('两轮都失败时返回空数组（宁可没有推荐，也不能拖垮正文）', async () => {
  const client = mockClient(() => ({ data: null, error: { message: 'down' } }));
  assert.deepEqual(await fetchRelatedArticles(client, CURRENT), []);
});

test('没有 event_id 时只按栏目查', async () => {
  const calls: Record<string, string>[] = [];
  const client = mockClient(() => ({ data: [row('b')], error: null }), calls);

  const got = await fetchRelatedArticles(client, { id: 'self', event_id: null, category: 'regulatory' });
  assert.deepEqual(got.map((r) => r.id), ['b']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].event_id, undefined);
});

test('没有 event_id 也没有栏目时不查任何东西', async () => {
  const calls: Record<string, string>[] = [];
  const client = mockClient(() => ({ data: [row('b')], error: null }), calls);

  const got = await fetchRelatedArticles(client, { id: 'self', event_id: null, category: null });
  assert.deepEqual(got, []);
  assert.equal(calls.length, 0);
});

test('只保留需要的字段，不把正文带进组件', async () => {
  const client = mockClient(() => ({
    data: [{ ...row('a'), content: '很长的正文', content_html: '<p>x</p>' }],
    error: null,
  }));

  const got = await fetchRelatedArticles(client, CURRENT);
  assert.deepEqual(Object.keys(got[0]).sort(), ['category', 'id', 'pub_date', 'source_name', 'title']);
});
