import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { translateArticle, translateParagraphs, translateTitle } from '../src/lib/translate';

const realFetch = globalThis.fetch;
const envKeys = ['LLM_API_KEY', 'DEEPSEEK_API_KEY', 'LLM_API_URL', 'LLM_BASE_URL', 'LLM_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

type Reply = { body?: unknown; status?: number; reject?: Error };
let calls: string[] = [];
let queue: Reply[] = [];

/** 装一个假的 LLM：按顺序吐出预置回复，并把每次请求的 prompt 记下来。 */
function installFetch() {
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body.messages[0].content as string);
    const reply = queue.shift() ?? { body: { choices: [{ message: { content: '[]' } }] } };
    if (reply.reject) throw reply.reject;
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => reply.body,
    } as unknown as Response;
  }) as typeof fetch;
}

function llmSays(content: string): Reply {
  return { body: { choices: [{ message: { content } }] } };
}

beforeEach(() => {
  for (const key of envKeys) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  process.env.LLM_API_KEY = 'test-key';
  calls = [];
  queue = [];
  installFetch();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of envKeys) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

describe('translateTitle', () => {
  it('把译文原样返回', async () => {
    queue = [llmSays('国际金融公司签署 70 亿美元信用保险协议')];
    const out = await translateTitle('IFC inks US$7bn credit insurance deal');
    assert.equal(out, '国际金融公司签署 70 亿美元信用保险协议');
  });

  it('剥掉模型自带的引号与「译文：」前缀', async () => {
    queue = [llmSays('“反向保理在亚洲加速普及”')];
    assert.equal(await translateTitle('Reverse factoring gains ground in Asia'), '反向保理在亚洲加速普及');

    queue = [llmSays('译文：反向保理在亚洲加速普及')];
    assert.equal(await translateTitle('Reverse factoring gains ground in Asia'), '反向保理在亚洲加速普及');

    queue = [llmSays('翻译: 反向保理在亚洲加速普及')];
    assert.equal(await translateTitle('Reverse factoring gains ground in Asia'), '反向保理在亚洲加速普及');
  });

  it('只要第一行，模型多说的话丢掉', async () => {
    queue = [llmSays('反向保理在亚洲加速普及\n\n说明：原文使用了 gains ground 一词。')];
    assert.equal(await translateTitle('Reverse factoring gains ground in Asia'), '反向保理在亚洲加速普及');
  });

  it('没有 API Key 时返回 null，不抛错', async () => {
    delete process.env.LLM_API_KEY;
    assert.equal(await translateTitle('Some title here'), null);
    assert.equal(calls.length, 0);
  });

  it('HTTP 失败时返回 null，不抛错（绝不因翻译失败丢文章）', async () => {
    queue = [{ status: 500, body: {} }];
    assert.equal(await translateTitle('Some title here'), null);
  });

  it('网络异常时返回 null', async () => {
    queue = [{ reject: new Error('socket hang up') }];
    assert.equal(await translateTitle('Some title here'), null);
  });

  it('返回空内容时返回 null', async () => {
    queue = [llmSays('   ')];
    assert.equal(await translateTitle('Some title here'), null);
  });
});

describe('translateParagraphs', () => {
  it('逐段译出等长数组', async () => {
    queue = [llmSays(JSON.stringify(['第一段译文。', '第二段译文。']))];
    const out = await translateParagraphs(['First paragraph.', 'Second paragraph.']);
    assert.deepEqual(out, ['第一段译文。', '第二段译文。']);
  });

  it('6 段一次调用，长文分批', async () => {
    queue = [
      llmSays(JSON.stringify(Array.from({ length: 6 }, (_, i) => `第一批 ${i}`))),
      llmSays(JSON.stringify(Array.from({ length: 6 }, (_, i) => `第二批 ${i}`))),
      llmSays(JSON.stringify(Array.from({ length: 6 }, (_, i) => `第三批 ${i}`))),
    ];
    const input = Array.from({ length: 18 }, (_, i) => `Paragraph number ${i} in English.`);
    const out = await translateParagraphs(input);
    assert.equal(out.length, 18);
    assert.equal(calls.length, 3);
    assert.match(calls[0], /Paragraph number 0/);
    assert.equal(calls[0].includes('Paragraph number 6'), false);
  });

  it('超过 30 段的部分不翻，也不报错', async () => {
    // 40 段 × 60 字符 = 2400 字符，字符数没超，是段数上限先触发
    queue = Array.from({ length: 5 }, () =>
      llmSays(JSON.stringify(Array.from({ length: 6 }, () => '译文'))),
    );
    const input = Array.from({ length: 40 }, (_, i) => `Paragraph number ${i} in English.`.padEnd(60, ' '));
    const out = await translateParagraphs(input);
    assert.equal(out.length, 30);
    assert.equal(calls.length, 5);
  });

  it('字符数超上限时按段落边界截断，不切半段', async () => {
    // 每段 2000 字符，9000 字符上限只能装 4 段（第 5 段会越界）
    const long = 'x'.repeat(2000);
    queue = Array.from({ length: 4 }, () =>
      llmSays(JSON.stringify(Array.from({ length: 6 }, () => '译文'))),
    );
    const out = await translateParagraphs(Array.from({ length: 12 }, () => long));
    assert.equal(out.length, 4);
    assert.equal(calls.length, 1);
  });

  it('条数对不上整批弃用，给空串而不是错位译文', async () => {
    queue = [llmSays(JSON.stringify(['只回了一段。']))];
    const out = await translateParagraphs(['First paragraph.', 'Second paragraph.']);
    assert.deepEqual(out, ['', '']);
  });

  it('模型返回非数组时整批弃用', async () => {
    queue = [llmSays('{"a": 1}')];
    assert.deepEqual(await translateParagraphs(['First paragraph.']), ['']);
  });

  it('容忍模型套的 ```json 代码块', async () => {
    queue = [llmSays('```json\n["第一段译文。"]\n```')];
    assert.deepEqual(await translateParagraphs(['First paragraph.']), ['第一段译文。']);
  });

  it('返回的数组里有非字符串项时该项置空', async () => {
    queue = [llmSays(JSON.stringify(['正常译文。', 42]))];
    assert.deepEqual(await translateParagraphs(['One paragraph here.', 'Another one here.']), ['正常译文。', '']);
  });

  it('空输入不调用模型', async () => {
    assert.deepEqual(await translateParagraphs([]), []);
    assert.equal(calls.length, 0);
  });

  it('没有 API Key 时返回空数组', async () => {
    delete process.env.LLM_API_KEY;
    assert.deepEqual(await translateParagraphs(['First paragraph.']), []);
  });
});

describe('translateArticle', () => {
  it('标题与正文一次拿到', async () => {
    queue = [
      llmSays('国际保理规模创新高'),
      llmSays(JSON.stringify(['第一段。', '第二段。'])),
    ];
    const out = await translateArticle('Global factoring volumes hit record', ['Para one text.', 'Para two text.']);
    assert.equal(out.title, '国际保理规模创新高');
    assert.deepEqual(out.paragraphs, ['第一段。', '第二段。']);
  });

  it('标题翻译失败不影响正文', async () => {
    queue = [
      { status: 500, body: {} },
      llmSays(JSON.stringify(['第一段。'])),
    ];
    const out = await translateArticle('Global factoring volumes hit record', ['Para one text.']);
    assert.equal(out.title, null);
    assert.deepEqual(out.paragraphs, ['第一段。']);
  });
});
