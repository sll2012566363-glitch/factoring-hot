import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_KEY_RATE_LIMIT,
  KEY_SCOPES,
  describeKeyStatus,
  describeScopes,
  extractPresentedKey,
  generateApiKey,
  hasScope,
  hashApiKey,
  maskApiKey,
  normalizeScopes,
  parseApiKey,
  resolveKeyLimit,
} from '../src/lib/api-keys';

/** 固定随机源，让生成结果可断言。 */
function fixedRandom(seed: number): (size: number) => Buffer {
  return (size: number) => Buffer.alloc(size, seed);
}

describe('generateApiKey', () => {
  it('形如 bhk_<8位前缀>_<32位密钥>', () => {
    const generated = generateApiKey(fixedRandom(0xab));
    assert.match(generated.key, /^bhk_[0-9a-f]{8}_[0-9a-f]{32}$/);
    assert.equal(generated.prefix.length, 8);
    assert.equal(generated.key.split('_')[1], generated.prefix);
  });

  it('前缀恰好是 key 的第二段', () => {
    const generated = generateApiKey(fixedRandom(0x12));
    assert.equal(generated.key, `bhk_${generated.prefix}_${'12'.repeat(16)}`);
  });

  it('hash 是完整 key 的 sha256（含前缀），这样一次唯一索引就能查到', () => {
    const generated = generateApiKey(fixedRandom(0x01));
    assert.equal(generated.hash, hashApiKey(generated.key));
    assert.match(generated.hash, /^[0-9a-f]{64}$/);
  });

  it('两次生成互不相同', () => {
    const a = generateApiKey();
    const b = generateApiKey();
    assert.notEqual(a.key, b.key);
    assert.notEqual(a.hash, b.hash);
  });
});

describe('parseApiKey', () => {
  it('认合法格式', () => {
    const parsed = parseApiKey('bhk_1a2b3c4d_' + 'a'.repeat(32));
    assert.deepEqual(parsed, { prefix: '1a2b3c4d', secret: 'a'.repeat(32) });
  });

  it('前后空白容忍（从聊天窗口复制常带空格）', () => {
    assert.ok(parseApiKey('  bhk_1a2b3c4d_' + 'a'.repeat(32) + '  '));
  });

  it('格式不对一律返回 null —— 调用方据此不查库', () => {
    for (const bad of [
      '', 'bhk', 'bhk_', 'bhk__' + 'a'.repeat(32),
      'bhk_1a2b3c4d_' + 'a'.repeat(31),     // 短一位
      'bhk_1a2b3c4d_' + 'a'.repeat(33),     // 长一位
      'bhk_1a2b3c4d_' + 'g'.repeat(32),     // 非十六进制
      'bhk_1a2b3c4Z_' + 'a'.repeat(32),     // 前缀混入大写
      'xhk_1a2b3c4d_' + 'a'.repeat(32),     // scheme 不对
      'wbpk_1a2b3c4d_' + 'a'.repeat(32),    // 拿平台的 publishable key 来充数
    ]) {
      assert.equal(parseApiKey(bad), null, `不该通过：${bad}`);
    }
  });

  it('大写密文不接受：生成的 key 全是小写，大写基本是手抄错', () => {
    assert.equal(parseApiKey('bhk_1a2b3c4d_' + 'A'.repeat(32)), null);
  });

  it('null / undefined 不炸', () => {
    assert.equal(parseApiKey(null), null);
    assert.equal(parseApiKey(undefined), null);
  });
});

describe('maskApiKey', () => {
  it('只露前缀', () => {
    assert.equal(maskApiKey('1a2b3c4d'), 'bhk_1a2b3c4d_••••••');
  });

  it('前缀缺失时给一个不冒充真实 key 的占位', () => {
    assert.equal(maskApiKey(''), 'bhk_••••••••');
    assert.equal(maskApiKey(null), 'bhk_••••••••');
  });
});

describe('normalizeScopes / describeScopes / hasScope', () => {
  it('只留合法值并去重', () => {
    assert.deepEqual(normalizeScopes(['write', 'read', 'write', 'bogus']), ['read', 'write']);
  });

  it('read 恒排在前，同一把 key 不会显示成两种顺序', () => {
    assert.deepEqual(normalizeScopes(['write', 'read']), ['read', 'write']);
  });

  it('全非法 → 空数组（调用方据此拒绝创建）', () => {
    assert.deepEqual(normalizeScopes(['admin']), []);
    assert.deepEqual(normalizeScopes(null), []);
  });

  it('中文说明', () => {
    assert.equal(describeScopes(['read']), '读取');
    assert.equal(describeScopes(['write']), '写入');
    assert.equal(describeScopes(['read', 'write']), '读取 + 写入');
    assert.equal(describeScopes([]), '无权限');
  });

  it('hasScope 按需判定', () => {
    assert.equal(hasScope(['read'], 'read'), true);
    assert.equal(hasScope(['read'], 'write'), false);
    assert.equal(hasScope(['read', 'write'], 'write'), true);
    assert.equal(hasScope(null, 'read'), false);
  });

  it('KEY_SCOPES 就是 read/write 两个', () => {
    assert.deepEqual(KEY_SCOPES, ['read', 'write']);
  });
});

describe('resolveKeyLimit', () => {
  it('没配就用默认顶格额度', () => {
    assert.equal(resolveKeyLimit(null), DEFAULT_KEY_RATE_LIMIT);
    assert.equal(resolveKeyLimit(undefined), DEFAULT_KEY_RATE_LIMIT);
    assert.equal(resolveKeyLimit(0), DEFAULT_KEY_RATE_LIMIT);
  });

  it('夹在 10–600', () => {
    assert.equal(resolveKeyLimit(1), 10);
    assert.equal(resolveKeyLimit(9999), 600);
    assert.equal(resolveKeyLimit(120), 120);
  });

  it('小数取整', () => {
    assert.equal(resolveKeyLimit(120.6), 121);
  });

  it('默认额度必须落在夹取区间内，否则「默认」本身就是个越界值', () => {
    assert.equal(resolveKeyLimit(DEFAULT_KEY_RATE_LIMIT), DEFAULT_KEY_RATE_LIMIT);
  });
});

describe('describeKeyStatus', () => {
  it('吊销与有效两种说法', () => {
    assert.equal(describeKeyStatus('active').label, '有效');
    assert.equal(describeKeyStatus('revoked').label, '已吊销');
    assert.equal(describeKeyStatus('revoked').tone, 'red');
  });

  it('未知状态按有效显示——库里没有别的状态值，真出现了说明有人手改过，不该悄悄变成「已吊销」', () => {
    assert.equal(describeKeyStatus('weird').label, '有效');
  });
});

describe('extractPresentedKey', () => {
  function reader(headers: Record<string, string>) {
    return (name: string) => headers[name.toLowerCase()] ?? null;
  }

  it('认 Authorization: Bearer（写接口一直用这个）', () => {
    assert.equal(extractPresentedKey(reader({ authorization: 'Bearer abc123' })), 'abc123');
  });

  it('大小写不敏感', () => {
    assert.equal(extractPresentedKey(reader({ authorization: 'bearer abc123' })), 'abc123');
  });

  it('也认 x-api-key', () => {
    assert.equal(extractPresentedKey(reader({ 'x-api-key': 'abc123' })), 'abc123');
  });

  it('两者都有时 Bearer 优先', () => {
    assert.equal(
      extractPresentedKey(reader({ authorization: 'Bearer first', 'x-api-key': 'second' })),
      'first'
    );
  });

  it('空 Bearer 不吞掉后面的 x-api-key', () => {
    assert.equal(
      extractPresentedKey(reader({ authorization: 'Bearer   ', 'x-api-key': 'second' })),
      'second'
    );
  });

  it('都没有就是 null', () => {
    assert.equal(extractPresentedKey(reader({})), null);
  });

  it('非 Bearer 的 Authorization 不认（Basic 之类不要误判成 key）', () => {
    assert.equal(extractPresentedKey(reader({ authorization: 'Basic dXNlcjpwYXNz' })), null);
  });
});
