import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeInviteError } from '../src/lib/invite-messages';

describe('describeInviteError 把库函数标识符翻成人话', () => {
  it('邀请码不存在', () => {
    assert.equal(describeInviteError('invalid_code'), '邀请码不存在，请核对后重试');
  });

  it('码已被用过', () => {
    assert.equal(describeInviteError('code_used'), '这个邀请码已经用过了');
  });

  it('码已过期', () => {
    assert.match(describeInviteError('code_expired'), /已过期/);
  });

  it('码已撤销', () => {
    assert.equal(describeInviteError('code_revoked'), '这个邀请码已被撤销');
  });

  it('撤销一条已使用的码会被拒', () => {
    assert.equal(describeInviteError('already_used'), '已经用过的邀请码不能撤销');
  });

  // 真实报错往往带前后文（PostgREST 会拼 "P0001: invalid_code"），不能被前缀带偏
  it('能识别被包在长消息里的标识', () => {
    assert.equal(describeInviteError('P0001: invalid_code'), '邀请码不存在，请核对后重试');
  });

  // 顺序敏感：invalid_recovery_code 含 recovery_code，不能让 recovery_code_unset 抢先
  it('恢复码错误不会被未设定规则抢走', () => {
    assert.equal(describeInviteError('invalid_recovery_code'), '恢复码不正确');
    assert.match(describeInviteError('recovery_code_unset'), /尚未设置恢复码/);
  });

  it('恢复码太短有专门提示', () => {
    assert.equal(describeInviteError('code_too_short'), '恢复码至少 8 位');
  });

  it('已有管理员时拒绝认领', () => {
    assert.equal(describeInviteError('admin_exists'), '当前已有在职管理员，不能认领');
  });

  it('权限与登录态也有对应文案', () => {
    assert.equal(describeInviteError('forbidden'), '当前账号没有这个权限');
    assert.equal(describeInviteError('not authenticated'), '还没有登录');
  });

  // 认不出来的错误原样返回，不能吞掉真实原因
  it('未知错误原样透出', () => {
    assert.equal(describeInviteError('some_unknown_failure'), 'some_unknown_failure');
    assert.equal(describeInviteError(''), '');
  });
});
