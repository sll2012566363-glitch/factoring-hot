import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeAdminError, stripPlatformPrefix } from '../src/lib/admin-errors';

describe('stripPlatformPrefix', () => {
  it('剥掉 DATABASE_ 错误码前缀', () => {
    assert.equal(stripPlatformPrefix('DATABASE_P0001: forbidden'), 'forbidden');
    assert.equal(stripPlatformPrefix('DATABASE_42501: permission denied'), 'permission denied');
  });

  it('没有前缀时原样返回', () => {
    assert.equal(stripPlatformPrefix('forbidden'), 'forbidden');
  });

  it('顺手去掉首尾空白', () => {
    assert.equal(stripPlatformPrefix('  forbidden  '), 'forbidden');
  });
});

describe('describeAdminError · 管理员保护门禁', () => {
  it('每个门禁都必须翻成人话，且说清为什么', () => {
    const cases: Array<[string, RegExp]> = [
      ['cannot demote yourself', /不能降级自己/],
      ['cannot remove last admin', /唯一的管理员/],
      ['cannot disable yourself', /不能停用自己/],
      ['cannot disable last admin', /唯一的管理员/],
      ['cannot_delete_last_admin', /唯一管理员/],
    ];
    for (const [raw, pattern] of cases) {
      const text = describeAdminError(raw);
      assert.match(text, pattern, `${raw} 没翻对：${text}`);
    }
  });

  it('不带平台前缀的报错也能翻', () => {
    assert.match(describeAdminError('DATABASE_P0001: cannot remove last admin'), /唯一的管理员/);
  });

  it('「降级自己」和「降级最后一个管理员」说的话不一样——两种情形该怎么做不同', () => {
    assert.notEqual(describeAdminError('cannot demote yourself'), describeAdminError('cannot remove last admin'));
  });
});

describe('describeAdminError · 恢复通道', () => {
  it('已经有管理员时，告诉人去找那位管理员，而不是让他继续试', () => {
    const text = describeAdminError('admin_exists');
    assert.match(text, /还有在职管理员/);
    assert.match(text, /不需要恢复/);
  });

  it('身份失效单独说，不和权限混为一谈', () => {
    assert.match(describeAdminError('not authenticated'), /重新登录/);
    assert.notEqual(describeAdminError('not authenticated'), describeAdminError('forbidden'));
  });
});

describe('describeAdminError · 兜底', () => {
  it('认不出来的原样带回，绝不吞成「操作失败」让人无处查', () => {
    assert.equal(describeAdminError('some brand new db error'), 'some brand new db error');
  });

  it('空值给一句明确的占位', () => {
    assert.match(describeAdminError(''), /没有拿到具体原因/);
    assert.match(describeAdminError(null), /没有拿到具体原因/);
  });
});
