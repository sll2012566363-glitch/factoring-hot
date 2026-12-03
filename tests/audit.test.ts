import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeAuditAction, describeAuditDetail, describeAuditTarget } from '../src/lib/audit';

describe('describeAuditAction', () => {
  it('已知动作翻成中文并带色调', () => {
    assert.equal(describeAuditAction('login').label, '登录');
    assert.equal(describeAuditAction('admin_set_status').tone, 'gold');
    assert.equal(describeAuditAction('login_blocked').tone, 'red');
  });

  it('未知动作原样显示——审计里出现新动作时必须看得见，不能吞成「未知」', () => {
    assert.equal(describeAuditAction('new_action_from_future').label, 'new_action_from_future');
    assert.equal(describeAuditAction('new_action_from_future').tone, 'muted');
  });

  it('空动作给出可读占位，不返回空串', () => {
    assert.equal(describeAuditAction('').label, '未知动作');
  });
});

describe('describeAuditDetail', () => {
  it('角色变更说清新角色', () => {
    assert.equal(describeAuditDetail('admin_set_role', { role: 'admin' }), '新角色：管理员');
    assert.equal(describeAuditDetail('admin_set_role', { role: 'member' }), '新角色：普通用户');
  });

  it('启停账号说清新状态', () => {
    assert.equal(describeAuditDetail('admin_set_status', { status: 'disabled' }), '新状态：已停用');
  });

  it('停用期间登录能看到当时的状态', () => {
    assert.equal(describeAuditDetail('login_blocked', { status: 'disabled' }), '账号状态：已停用');
  });

  it('AI 开关变更说清开还是关', () => {
    assert.equal(describeAuditDetail('admin_set_ai_control', { enabled: false }), '已关闭');
    assert.equal(describeAuditDetail('admin_set_ai_control', { enabled: true }), '已开启');
  });

  it('AI 开关的 enabled 不是布尔时不给误导性文案', () => {
    assert.equal(describeAuditDetail('admin_set_ai_control', { enabled: 'false' }), '');
  });

  it('detail 为空或字段缺失时返回空串', () => {
    assert.equal(describeAuditDetail('login', null), '');
    assert.equal(describeAuditDetail('admin_set_role', {}), '');
    assert.equal(describeAuditDetail('login', { unrelated: 1 }), '');
  });

  it('未知取值不隐藏，原样回显', () => {
    assert.equal(describeAuditDetail('admin_set_role', { role: 'owner' }), '新角色：owner');
  });
});

describe('describeAuditTarget', () => {
  it('有名字用名字', () => {
    assert.equal(describeAuditTarget('张三', 'EchhGXFadSANiCSaVim2wQ'), '张三');
  });

  it('对象已注销（profiles 删了）时退回 id 片段，不显示整串', () => {
    const text = describeAuditTarget(null, 'EchhGXFadSANiCSaVim2wQ');
    assert.ok(text.includes('已注销'));
    assert.ok(!text.includes('EchhGXFadSANiCSaVim2wQ'));
  });

  it('都没有时给破折号', () => {
    assert.equal(describeAuditTarget(null, null), '—');
  });
});

describe('describeAuditDetail · 处理反馈', () => {
  it('把改前改后翻成中文', () => {
    assert.equal(describeAuditDetail('admin_set_feedback_status', { from: 'open', to: 'handled' }), '待处理 → 已处理');
  });

  it('带备注时附在后面，原样不裁剪', () => {
    const text = describeAuditDetail('admin_set_feedback_status', {
      from: 'open',
      to: 'ignored',
      note: '这条是重复提交',
    });
    assert.equal(text, '待处理 → 不处理 · 备注：这条是重复提交');
  });

  it('缺 from/to 时返回空串，不显示半句话', () => {
    assert.equal(describeAuditDetail('admin_set_feedback_status', { note: '只有备注' }), '');
  });
});

describe('describeAuditTarget · 处理反馈', () => {
  it('反馈的 target_id 是反馈编号，不能显示成「已注销账号」', () => {
    const text = describeAuditTarget(null, '5', 'admin_set_feedback_status');
    assert.equal(text, '反馈 #5');
  });

  it('不传 action 时保持老行为（向后兼容）', () => {
    assert.ok(describeAuditTarget(null, 'EchhGXFadSANiCSaVim2wQ').includes('已注销'));
  });
});
