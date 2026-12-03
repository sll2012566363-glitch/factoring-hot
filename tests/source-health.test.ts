import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_PAUSE_AFTER_FAILURES,
  AUTO_PAUSE_MARKER,
  describeSourceError,
  isAutoPaused,
  shouldAutoPause,
  stripAutoPauseMarker,
} from '../src/lib/source-health';

describe('shouldAutoPause', () => {
  it('未达阈值不停', () => {
    for (let n = 0; n < AUTO_PAUSE_AFTER_FAILURES; n++) {
      assert.equal(shouldAutoPause(n), false, `失败 ${n} 次不应暂停`);
    }
  });

  it('达到阈值就停，且只停一次不会抖动', () => {
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES), true);
    assert.equal(shouldAutoPause(AUTO_PAUSE_AFTER_FAILURES + 1), true);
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

  it('达到阈值带标记前缀，后台据此识别', () => {
    const text = describeSourceError(5, 'ECONNRESET');
    assert.ok(text.startsWith(AUTO_PAUSE_MARKER));
    assert.ok(text.includes('连续失败 5 次'));
    assert.ok(text.includes('ECONNRESET'));
  });

  it('超长错误被截断，不把整段 HTML 写进库', () => {
    const text = describeSourceError(5, 'x'.repeat(5000));
    assert.ok(text.length <= 500);
  });

  it('没有错误信息时给兜底文案，不留空', () => {
    assert.equal(describeSourceError(1, null), 'Unknown fetch error');
    assert.equal(describeSourceError(1, ''), 'Unknown fetch error');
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
      stripAutoPauseMarker(`${AUTO_PAUSE_MARKER} 连续失败 5 次：ECONNRESET`),
      '连续失败 5 次：ECONNRESET'
    );
  });

  it('没有标记时原样返回', () => {
    assert.equal(stripAutoPauseMarker('ECONNRESET'), 'ECONNRESET');
    assert.equal(stripAutoPauseMarker(null), '');
  });
});
