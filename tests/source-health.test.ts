import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_PAUSE_AFTER_CONNECTION_FAILURES,
  AUTO_PAUSE_AFTER_FAILURES,
  AUTO_PAUSE_MARKER,
  classifyFetchFailure,
  describeSourceError,
  isAutoPaused,
  isProbeDue,
  probeDelayMs,
  shouldAutoPause,
  stripAutoPauseMarker,
} from '../src/lib/source-health';

describe('classifyFetchFailure', () => {
  it('把 undici 的 fetch failed 认成连接层', () => {
    assert.equal(classifyFetchFailure('HTML failed: fetch failed'), 'connection');
  });

  it('带 cause 错误码时仍认成连接层', () => {
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) {
      assert.equal(
        classifyFetchFailure(`HTML failed: fetch failed [${code}]`),
        'connection',
        code
      );
    }
  });

  it('超时算连接层（等一会儿可能就好）', () => {
    assert.equal(
      classifyFetchFailure('HTML failed: The operation was aborted due to timeout'),
      'connection'
    );
  });

  it('5xx 算连接层，4xx 算内容层', () => {
    assert.equal(classifyFetchFailure('HTML failed: HTTP 502'), 'connection');
    assert.equal(classifyFetchFailure('HTML failed: HTTP 404'), 'content');
  });

  it('解析不出内容算内容层——重试没有意义', () => {
    assert.equal(classifyFetchFailure('HTML failed: no articles matched selector'), 'content');
    assert.equal(classifyFetchFailure('RSS failed: Unexpected close tag'), 'content');
  });

  it('空错误保守归内容层', () => {
    assert.equal(classifyFetchFailure(null), 'content');
    assert.equal(classifyFetchFailure(''), 'content');
  });
});

describe('shouldAutoPause', () => {
  it('内容层：未达阈值不停', () => {
    for (let n = 0; n < AUTO_PAUSE_AFTER_FAILURES; n++) {
      assert.equal(shouldAutoPause(n, 'content'), false, `失败 ${n} 次不应暂停`);
    }
  });

  it('内容层：达到阈值就停，且只停一次不会抖动', () => {
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES, 'content'), true);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES + 1, 'content'), true);
  });

  it('连接层阈值比内容层宽：网络抖动不该 5 次就停', () => {
    assert.ok(AUTO_PAUSE_AFTER_CONNECTION_FAILURES > AUTO_PAUSE_AFTER_FAILURES);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES, 'connection'), false);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_CONNECTION_FAILURES - 1, 'connection'), false);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_CONNECTION_FAILURES, 'connection'), true);
  });

  it('不传层级时按内容层这一档判（向后兼容）', () => {
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES), true);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES - 1), false);
  });

  it('异常输入不误停', () => {
    assert.equal(shouldAutoPause(Number.NaN), false);
    assert.equal(shouldAutoPause(-1), false);
  });
});

describe('describeSourceError', () => {
  it('未达阈值不带标记', () => {
    const text = describeSourceError(2, 'ECONNRESET');
    assert.equal(text, 'ECONNRESET');
    assert.ok(!text.startsWith(AUTO_PAUSE_MARKER));
  });

  it('内容层达到阈值带标记前缀，并注明层级', () => {
    const text = describeSourceError(5, 'no articles matched selector');
    assert.ok(text.startsWith(AUTO_PAUSE_MARKER));
    assert.ok(text.includes('连续失败 5 次'));
    assert.ok(text.includes('内容层'));
  });

  it('连接层 5 次还不带标记，12 次才带', () => {
    assert.ok(!describeSourceError(5, 'HTML failed: fetch failed').startsWith(AUTO_PAUSE_MARKER));
    const text = describeSourceError(12, 'HTML failed: fetch failed');
    assert.ok(text.startsWith(AUTO_PAUSE_MARKER));
    assert.ok(text.includes('连接层'));
  });

  it('超长错误被截断，不把整段 HTML 写进库', () => {
    const text = describeSourceError(5, 'x'.repeat(5000), 'content');
    assert.ok(text.length <= 500);
  });

  it('没有错误信息时给兜底文案，不留空', () => {
    assert.equal(describeSourceError(1, null), 'Unknown fetch error');
    assert.equal(describeSourceError(1, ''), 'Unknown fetch error');
  });
});

describe('probeDelayMs / isProbeDue（半开试探）', () => {
  it('刚停下 1 小时后才试探', () => {
    assert.equal(probeDelayMs(AUTO_PAUSE_AFTER_CONNECTION_FAILURES, 'connection'), 60 * 60 * 1000);
  });

  it('每再失败一次，退避翻倍，24 小时封顶', () => {
    const h = (n: number) => probeDelayMs(n, 'connection') / 3600_000;
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES), 1);
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES + 1), 2);
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES + 2), 4);
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES + 3), 8);
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES + 4), 24);
    assert.equal(h(AUTO_PAUSE_AFTER_CONNECTION_FAILURES + 99), 24, '封顶后不再增长');
  });

  it('内容层的源退避也按自己的阈值算，不会每小时去敲一次', () => {
    const h = (n: number) => probeDelayMs(n, 'content') / 3600_000;
    assert.equal(h(AUTO_PAUSE_AFTER_FAILURES), 1);
    assert.equal(h(AUTO_PAUSE_AFTER_FAILURES + 1), 2);
  });

  it('到点才放行试探', () => {
    const now = Date.parse('2026-12-04T12:00:00Z');
    const paused = (hoursAgo: number) =>
      new Date(now - hoursAgo * 3600_000).toISOString();
    // 停了 30 分钟，还不到 1 小时
    assert.equal(isProbeDue(12, paused(0.5), 'connection', now), false);
    // 停了 61 分钟，该试了
    assert.equal(isProbeDue(12, paused(61 / 60), 'connection', now), true);
    // 已经失败到第 13 次，退避 2 小时，停了 90 分钟还不够
    assert.equal(isProbeDue(13, paused(1.5), 'connection', now), false);
    assert.equal(isProbeDue(13, paused(2.1), 'connection', now), true);
  });

  it('没有暂停时刻时当作该试，避免老数据永远不动', () => {
    assert.equal(isProbeDue(12, null, 'connection'), true);
    assert.equal(isProbeDue(12, '', 'connection'), true);
    assert.equal(isProbeDue(12, 'not-a-date', 'connection'), true);
  });
});

describe('isAutoPaused', () => {
  it('在采的源永远不算自动暂停', () => {
    assert.equal(isAutoPaused(true, `${AUTO_PAUSE_MARKER} 连续失败 5 次：x`), false);
  });

  it('停用且有标记才算自动暂停', () => {
    assert.equal(isAutoPaused(false, `${AUTO_PAUSE_MARKER} 连续失败 5 次：x`), true);
  });

  it('人工停用（无标记）不算——恢复按钮不能把它拉起来', () => {
    assert.equal(isAutoPaused(false, null), false);
    assert.equal(isAutoPaused(false, 'ECONNRESET'), false);
  });
});

describe('stripAutoPauseMarker', () => {
  it('去掉标记，只留原因', () => {
    assert.equal(
      stripAutoPauseMarker(`${AUTO_PAUSE_MARKER} 连续失败 5 次（内容层）：no articles matched selector`),
      '连续失败 5 次（内容层）：no articles matched selector'
    );
  });

  it('没有标记时原样返回', () => {
    assert.equal(stripAutoPauseMarker('ECONNRESET'), 'ECONNRESET');
    assert.equal(stripAutoPauseMarker(null), '');
  });

  it('从库里的旧文案能反推出当初属于哪一层', () => {
    // 2026-12-04 那批被误停的源留下的正是这条文案
    const legacy = stripAutoPauseMarker(
      `${AUTO_PAUSE_MARKER} 连续失败 5 次：HTML failed: fetch failed`
    );
    assert.equal(classifyFetchFailure(legacy), 'connection');
  });
});
