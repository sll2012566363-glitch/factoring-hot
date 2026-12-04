/**
 * 审计记录的展示口径。
 *
 * 审计表里只存动作代码（`admin_set_role` 这种），展示层负责翻译成人话；
 * 翻译放在纯函数里，是为了后台与服务端导出能共用同一套说法，不会一处叫「启停账号」
 * 一处叫「用户状态变更」。
 */

import { describeFeedbackStatus } from './feedback';

export type AuditTone = 'navy' | 'gold' | 'red' | 'muted';

export type AuditActionMeta = { label: string; tone: AuditTone; hint: string };

const ACTIONS: Record<string, AuditActionMeta> = {
  signup: { label: '首次登录建号', tone: 'navy', hint: '首位登录者自动成为管理员' },
  signin: { label: '登录', tone: 'muted', hint: '真实登录，每次登录各记一条' },
  login: { label: '活跃访问', tone: 'muted', hint: '同一账号 8 小时内只记一次，不是登录次数' },
  login_blocked: { label: '停用期间尝试登录', tone: 'red', hint: '账号已被停用，写入会被拒绝' },
  admin_set_role: { label: '调整角色', tone: 'gold', hint: '管理员操作' },
  admin_set_status: { label: '启停账号', tone: 'gold', hint: '管理员操作' },
  admin_set_ai_control: { label: 'AI 开关', tone: 'gold', hint: '管理员操作，下一轮管线生效' },
  admin_set_feedback_status: { label: '处理反馈', tone: 'gold', hint: '管理员操作，记下改前改后与备注' },
  account_delete: { label: '注销账号', tone: 'red', hint: '用户本人发起，个人数据已删除' },
  recovery_claim_admin: { label: '孤儿状态自领管理员', tone: 'red', hint: '站点已无在职管理员时的自助恢复' },
  admin_create_ai_model: { label: '新增 AI 模型', tone: 'gold', hint: '管理员操作，密钥加密入库' },
  admin_set_ai_model: { label: '调整 AI 模型', tone: 'gold', hint: '管理员操作，启用/默认配置变更' },
  admin_delete_ai_model: { label: '删除 AI 模型', tone: 'red', hint: '管理员操作，不可撤销' },
  admin_create_api_key: { label: '签发密钥', tone: 'gold', hint: '管理员操作，明文只出现一次' },
  admin_revoke_api_key: { label: '吊销密钥', tone: 'red', hint: '管理员操作，吊销立即生效' },
};

/** 未知动作原样显示，不要吞成「未知」——审计里出现新动作时必须看得见。 */
export function describeAuditAction(action: string): AuditActionMeta {
  return ACTIONS[action] ?? { label: action || '未知动作', tone: 'muted', hint: '' };
}

function readString(source: Record<string, unknown> | null, key: string): string {
  const value = source?.[key];
  return typeof value === 'string' && value ? value : '';
}

const LOGIN_METHOD_LABELS: Record<string, string> = {
  phone: '手机号验证码',
  email: '邮箱验证码',
  wechat: '微信扫码',
  workbuddy: 'WorkBuddy 账号',
  other: '其他方式',
  unknown: '未知方式',
};

/** 后台审计的筛选分组：只分四类，够用又好记 */
export type AuditGroup = 'auth' | 'account' | 'ai' | 'other';

const GROUP_OF: Record<string, AuditGroup> = {
  signin: 'auth',
  login: 'auth',
  login_blocked: 'auth',
  signup: 'auth',
  admin_set_role: 'account',
  admin_set_status: 'account',
  account_delete: 'account',
  recovery_claim_admin: 'account',
  admin_set_ai_control: 'ai',
  admin_create_ai_model: 'ai',
  admin_set_ai_model: 'ai',
  admin_delete_ai_model: 'ai',
  admin_create_api_key: 'ai',
  admin_revoke_api_key: 'ai',
};

export const AUDIT_GROUP_LABELS: Record<AuditGroup, string> = {
  auth: '登录',
  account: '账号权限',
  ai: 'AI 与接入',
  other: '其他',
};

/** 未登记的动作归「其他」，不会因为新增动作而在筛选里消失 */
export function auditGroup(action: string): AuditGroup {
  return GROUP_OF[action] ?? 'other';
}

const ROLE_LABELS: Record<string, string> = { admin: '管理员', member: '普通用户' };
const STATUS_LABELS: Record<string, string> = { active: '正常', disabled: '已停用' };

/** 把 detail 里的原始值翻成中文；没有可展示内容时返回空串（调用方据此隐藏那一列）。 */
export function describeAuditDetail(action: string, detail: Record<string, unknown> | null): string {
  if (!detail) return '';

  const role = readString(detail, 'role');
  const status = readString(detail, 'status');

  if (action === 'signin') {
    const method = readString(detail, 'method');
    return method ? `方式：${LOGIN_METHOD_LABELS[method] ?? method}` : '';
  }
  if (action === 'admin_set_role' && role) return `新角色：${ROLE_LABELS[role] ?? role}`;
  if (action === 'admin_set_status' && status) return `新状态：${STATUS_LABELS[status] ?? status}`;
  if (action === 'signup' && role) return `初始角色：${ROLE_LABELS[role] ?? role}`;
  if (action === 'login_blocked' && status) return `账号状态：${STATUS_LABELS[status] ?? status}`;
  if (action === 'account_delete' && role) return `注销前角色：${ROLE_LABELS[role] ?? role}`;
  if (action === 'admin_set_ai_control' && typeof detail.enabled === 'boolean') {
    return detail.enabled ? '已开启' : '已关闭';
  }
  if (action === 'admin_create_api_key') {
    const label = readString(detail, 'label');
    const scopes = Array.isArray(detail.scopes) ? detail.scopes.filter((s) => typeof s === 'string') : [];
    const scopeText = scopes.length ? `权限：${scopes.map((s) => (s === 'read' ? '读取' : '写入')).join(' + ')}` : '';
    return [label && `用途：${label}`, scopeText].filter(Boolean).join(' · ');
  }
  if (action === 'admin_revoke_api_key') {
    const label = readString(detail, 'label');
    return label ? `用途：${label}` : '';
  }
  if (action === 'admin_set_feedback_status') {
    const from = readString(detail, 'from');
    const to = readString(detail, 'to');
    const note = readString(detail, 'note');
    if (!from || !to) return '';
    const move = `${describeFeedbackStatus(from).label} → ${describeFeedbackStatus(to).label}`;
    // 备注是管理员自己写的原话，原样带出，不做长度裁剪（审计要能还原当时怎么判的）
    return note ? `${move} · 备注：${note}` : move;
  }

  return '';
}

/** 审计对象那一列：注销后 profiles 已经删了，只能退回显示 id 片段。 */
export function describeAuditTarget(name: string | null, id: string | null, action?: string): string {
  if (name) return name;
  if (!id) return '—';
  // 反馈的 target_id 是 feedback.id，不是用户 id——不区分会显示成「已注销账号 5…」
  if (action === 'admin_set_feedback_status') return `反馈 #${id}`;
  if (action === 'admin_create_api_key' || action === 'admin_revoke_api_key') return `密钥 #${id}`;
  return `已注销账号 ${id.slice(0, 6)}…`;
}
