import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readUsage, recordAiCall, type AiCallEntry } from '../src/lib/ai-accounting';

type Captured = Record<string, unknown> | null;

function clientStub(result: { error: { code?: string; message?: string } | null }) {
  const state: { payload: Captured } = { payload: null };
  const client = {
    from(table: string) {
      assert.equal(table, 'ai_calls');
      return {
        insert(payload: Record<string, unknown>) {
          state.payload = payload;
          return Promise.resolve(result);
        },
      };
    },
  };
  return { client: client as never, state };
}

const entry: AiCallEntry = {
  purpose: 'score',
  model: 'deepseek-chat',
  ok: true,
  latencyMs: 1234.6,
  statusCode: 200,
  promptTokens: 900,
  completionTokens: 120,
  totalTokens: 1020,
  articleId: 'abc',
};

describe('readUsage', () => {
  it('读出 OpenAI 兼容的用量字段', () => {
    const usage = readUsage({ usage: { prompt_tokens: 69, completion_tokens: 67, total_tokens: 136 } });
    assert.deepEqual(usage, { promptTokens: 69, completionTokens: 67, totalTokens: 136 });
  });

  it('没有 usage 时三项都是 null', () => {
    assert.deepEqual(readUsage({}), { promptTokens: null, completionTokens: null, totalTokens: null });
    assert.deepEqual(readUsage(null), { promptTokens: null, completionTokens: null, totalTokens: null });
  });

  it('字段类型不对时按缺失处理', () => {
    const usage = readUsage({ usage: { prompt_tokens: '69', completion_tokens: null, total_tokens: NaN } });
    assert.equal(usage.promptTokens, null);
    assert.equal(usage.completionTokens, null);
    assert.equal(usage.totalTokens, null);
  });
});

describe('recordAiCall', () => {
  it('成功时写入的字段与延迟取整正确', async () => {
    const { client, state } = clientStub({ error: null });
    await recordAiCall(client, entry);
    assert.equal(state.payload?.purpose, 'score');
    assert.equal(state.payload?.model, 'deepseek-chat');
    assert.equal(state.payload?.ok, true);
    assert.equal(state.payload?.latency_ms, 1235);
    assert.equal(state.payload?.status_code, 200);
    assert.equal(state.payload?.prompt_tokens, 900);
    assert.equal(state.payload?.batch_size, 1);
    assert.equal(state.payload?.article_id, 'abc');
  });

  it('表不存在时静默跳过，不抛错', async () => {
    const { client } = clientStub({ error: { code: '42P01', message: 'relation "public.ai_calls" does not exist' } });
    await assert.doesNotReject(() => recordAiCall(client, entry));
  });

  it('PGRST205（schema cache 未刷新）同样静默跳过', async () => {
    const { client } = clientStub({ error: { code: 'PGRST205', message: "Could not find the table 'public.ai_calls'" } });
    await assert.doesNotReject(() => recordAiCall(client, entry));
  });

  it('其他错误只告警，不影响主流程', async () => {
    const { client } = clientStub({ error: { code: '23514', message: 'violates check constraint' } });
    await assert.doesNotReject(() => recordAiCall(client, entry));
  });

  it('客户端直接抛异常也不外溢', async () => {
    const throwing = {
      from() {
        throw new Error('network down');
      },
    } as never;
    await assert.doesNotReject(() => recordAiCall(throwing, entry));
  });

  it('错误信息压缩空白并截断到 300 字', async () => {
    const { client, state } = clientStub({ error: null });
    await recordAiCall(client, { ...entry, ok: false, error: `HTTP 403\n\n  ${'x'.repeat(500)}` });
    const recorded = String(state.payload?.error);
    assert.ok(recorded.length <= 300, `长度 ${recorded.length}`);
    assert.ok(!recorded.includes('\n'), '不应含换行');
    assert.ok(recorded.startsWith('HTTP 403 x'), recorded.slice(0, 20));
  });

  it('负延迟被夹到 0，避免 check 约束拒绝整条记账', async () => {
    const { client, state } = clientStub({ error: null });
    await recordAiCall(client, { ...entry, latencyMs: -5 });
    assert.equal(state.payload?.latency_ms, 0);
  });
});
