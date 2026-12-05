'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bot,
  Check,
  Coins,
  Database,
  Eye,
  Heart,
  MessageSquare,
  Plus,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Timer,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import AppShell from '@/components/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  fetchAdminActivity,
  fetchAdminAuditLogs,
  fetchAdminFeedbacks,
  fetchAdminOverview,
  fetchAdminTopArticles,
  fetchAdminUsersPage,
  fetchAiControlRows,
  claimAdminWhenOrphaned,
  createAiModel,
  createInvite,
  deleteAiModel,
  fetchAiModels,
  fetchInvites,
  revokeInvite,
  setAiModel,
  testAiModel,
  setAiControl,
  setFeedbackStatus,
  setRecoveryCode,
  setUserRole,
  setUserStatus,
  LOGIN_METHOD_LABELS,
  type AiControlRow,
  type FeedbackRow,
} from '@/lib/account';
import { fetchAiUsage } from '@/lib/ai-console';
import { adminRequest } from '@/lib/admin-fetch';
import {
  AI_PROVIDERS,
  maskSecret,
  providerLabel,
  providerPreset,
  type AiModelRow,
} from '@/lib/ai-models';
import {
  AUDIT_GROUP_LABELS,
  auditGroup,
  describeAuditAction,
  describeAuditDetail,
  describeAuditTarget,
  type AuditGroup,
} from '@/lib/audit';
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  clampPage,
  describePage,
  hasNext,
  hasPrev,
  offsetOf,
} from '@/lib/paging';
import {
  countByStatus,
  describeFeedbackStatus,
  describeWaiting,
  pagePath,
  resolveNote,
  shortCategory,
  sortForReview,
} from '@/lib/feedback';
import type {
  AdminActivity,
  AdminOverview,
  AdminTopArticle,
  AdminUser,
  AuditLogRow,
  CreatedInvite,
  Invite,
} from '@/lib/cloud';
import type { AiUsagePayload } from '@/lib/ai-usage';

type Tab = 'overview' | 'sources' | 'users' | 'content' | 'ai' | 'models' | 'feedback' | 'audit';
type FeedbackFilter = 'all' | 'open' | 'handled' | 'ignored';

/** 信源健康聚合（来自 /api/admin/sources-health）。 */
type SourcesHealth = {
  total: number;
  healthy: number;
  failed: number;
  stale: number;
  paused: number;
  generatedAt: string;
  failedSources: {
    id: string;
    name: string;
    consecutiveFailures: number;
    lastFetchedAt: string | null;
    lastStatus: string | null;
    lastError: string | null;
  }[];
  pausedSources: {
    id: string;
    name: string;
    consecutiveFailures: number;
    lastFetchedAt: string | null;
    lastError: string;
  }[];
};

/** 「全部恢复」按钮的 busy 标记。单个恢复用信源 id，批量用一个不会撞的常量。 */
const ALL_SOURCES_BUSY = '__all__';

const PURPOSE_LABELS: Record<string, string> = {
  pre_filter: '预筛（判断是否值得打分）',
  score: '评分（五维打分）',
  probe: '探活（模型可用性探测）',
};

function formatTime(value?: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function formatNumber(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(value);
}

/** 邀请码有效期只关心到哪天，带上年份避免跨年看混。 */
function formatDay(value?: string | null): string {
  if (!value) return '长期有效';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(value));
}

/** 邀请码状态 → 中文标签 + 复用用户表格的状态配色。 */
const INVITE_STATE_META: Record<string, { label: string; className: string }> = {
  active: { label: '可用', className: 'is-active' },
  used: { label: '已使用', className: 'is-pending' },
  expired: { label: '已过期', className: 'is-disabled' },
  revoked: { label: '已撤销', className: 'is-disabled' },
};

/** token 量级差很大（探活几十，批量评分几千），统一到「万」更好比。 */
function formatTokens(value: number): string {
  if (value >= 1000000) return `${(value / 10000).toFixed(0)} 万`;
  if (value >= 10000) return `${(value / 10000).toFixed(1)} 万`;
  return formatNumber(value);
}

function DeltaBadge({ value }: { value: number | null }) {
  if (value === null) return <small>无对比基准</small>;
  const rounded = Math.round(value);
  const className = `ai-delta ${rounded > 0 ? 'is-up' : rounded < 0 ? 'is-down' : ''}`;
  return <small className={className}>{rounded > 0 ? `↑ ${rounded}%` : rounded < 0 ? `↓ ${Math.abs(rounded)}%` : '持平'} 环比上期</small>;
}

function maskEmail(value: string): string {
  if (!value) return '—';
  const [name, domain] = value.split('@');
  if (!domain) return value;
  return `${name.slice(0, 2)}***@${domain}`;
}

function maskPhone(value: string): string {
  if (!value) return '—';
  return value.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');
}

export default function AdminPage() {
  const { session, profile, loading: authLoading, isAdmin, openLogin, accessToken, refreshProfile } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [top, setTop] = useState<AdminTopArticle[]>([]);
  const [activity, setActivity] = useState<AdminActivity[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [audit, setAudit] = useState<AuditLogRow[]>([]);
  const [orphans, setOrphans] = useState<{ count: number; ageDays: number } | null>(null);
  const [orphanBusy, setOrphanBusy] = useState(false);
  const [orphanMessage, setOrphanMessage] = useState('');
  const [auditFilter, setAuditFilter] = useState<AuditGroup | 'all'>('all');
  const [auditQuery, setAuditQuery] = useState('');
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMessage, setActionMessage] = useState('');
  const [aiUsage, setAiUsage] = useState<AiUsagePayload | null>(null);
  const [aiError, setAiError] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiControls, setAiControls] = useState<AiControlRow[]>([]);
  const [controlMessage, setControlMessage] = useState('');
  const [controlBusy, setControlBusy] = useState('');
  const [feedbacks, setFeedbacks] = useState<FeedbackRow[]>([]);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackFilter>('all');
  const [feedbackBusy, setFeedbackBusy] = useState<number | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState('');
  const [noteDraft, setNoteDraft] = useState<Record<number, string>>({});
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState('');
  // 变量名不能叫 setRecoveryCode：会和下面从 account.ts 导入的同名函数撞车（那个是「设定恢复码」）
  const [recoveryCode, setClaimCode] = useState('');
  const [userTotal, setUserTotal] = useState(0);
  const [userPage, setUserPage] = useState(1);
  const [userPageSize, setUserPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [userQuery, setUserQuery] = useState('');
  const [userSearchDraft, setUserSearchDraft] = useState('');
  const [usersLoading, setUsersLoading] = useState(false);
  // 邀请码：生成后明文只出现一次，所以单独存一份 createdInvite 常驻展示，直到用户关掉
  const [invites, setInvites] = useState<Invite[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(false);
  const [inviteRole, setInviteRole] = useState<'member' | 'admin'>('member');
  const [inviteNote, setInviteNote] = useState('');
  const [inviteDays, setInviteDays] = useState(7);
  const [inviteMessage, setInviteMessage] = useState('');
  const [createdInvite, setCreatedInvite] = useState<CreatedInvite | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  // 恢复码：设定入口与「用恢复码领养」是两个不同动作，各自一份 state，避免互相把输入冲掉
  const [newRecoveryCode, setNewRecoveryCode] = useState('');
  const [recoverySetMessage, setRecoverySetMessage] = useState('');
  const [recoverySetBusy, setRecoverySetBusy] = useState(false);
  const [aiModels, setAiModels] = useState<AiModelRow[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsMessage, setModelsMessage] = useState('');
  const [modelBusy, setModelBusy] = useState('');
  const [addModelOpen, setAddModelOpen] = useState(false);
  const [modelForm, setModelForm] = useState({
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: '',
    label: '',
    note: '',
  });
  const [modelTest, setModelTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [sourcesHealth, setSourcesHealth] = useState<SourcesHealth | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesError, setSourcesError] = useState('');
  const [sourcesBusy, setSourcesBusy] = useState<string | null>(null);
  const [sourcesMessage, setSourcesMessage] = useState('');
  const refresh = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      // 用户列表不再跟着首屏拉全量：它现在按页取（见 loadUsers）。
      const [nextOverview, nextTop, nextActivity, nextAudit, nextFeedbacks] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminTopArticles(days, 12),
        fetchAdminActivity(24),
        fetchAdminAuditLogs(60),
        fetchAdminFeedbacks(120),
      ]);
      if (!nextOverview) setError('读取管理数据失败，请确认当前账号仍有管理员权限。');
      setOverview(nextOverview);
      setTop(nextTop);
      setActivity(nextActivity);
      setAudit(nextAudit);
      // 反馈跟着首屏一起拉：Tab 上的待处理角标要在一进后台就能看见，
      // 不能等管理员正好点到那一页才出现——那样角标等于没有。
      setFeedbacks(sortForReview(nextFeedbacks));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, days]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /**
   * 取一页用户。翻页与搜索都走它，不再动首屏那批统计。
   * 取回后用 clampPage 校正页码：删到只剩一页时，停在第 2 页会看到空表格。
   */
  const loadUsers = useCallback(async (page: number, query: string) => {
    if (!isAdmin) return;
    setUsersLoading(true);
    const result = await fetchAdminUsersPage({
      limit: userPageSize,
      offset: offsetOf(page, userPageSize),
      search: query,
    });
    setUsers(result.rows);
    setUserTotal(result.total);
    setUserPage(clampPage(page, result.total, userPageSize));
    setUsersLoading(false);
  }, [isAdmin, userPageSize]);

  useEffect(() => {
    void loadUsers(userPage, userQuery);
    // userPageSize 变了要回到第 1 页，否则 offset 会指到别的地方
  }, [loadUsers, userPage, userQuery]);

  const loadAiUsage = useCallback(async () => {
    if (!isAdmin) return;
    // 这里不再按 accessToken 早退：token 由 adminRequest 现取，React 里这份
    // 快照可能已经过期（详见 lib/admin-fetch.ts）。真没凭证时它会给出提示。
    setAiLoading(true);
    setAiError('');
    const [result, controls] = await Promise.all([
      fetchAiUsage(accessToken ?? '', days),
      // 开关列表走浏览器端 SDK，与上面的服务端聚合互不影响：
      // 一边失败不该把另一边也拖成空白。
      fetchAiControlRows().catch(() => [] as AiControlRow[]),
    ]);
    setAiControls(controls);
    if (result.ok) setAiUsage(result.payload);
    else {
      setAiUsage(null);
      // 401/403 说明 token 或权限出了问题，直接说出来，不要让面板空着。
      setAiError(result.message);
    }
    setAiLoading(false);
  }, [isAdmin, accessToken, days]);

  useEffect(() => {
    // 只在切到 AI 页时取数：这块要扫几千行记账，不值得每次进后台都跑。
    if (tab === 'ai') void loadAiUsage();
  }, [tab, loadAiUsage]);

  const loadFeedbacks = useCallback(async () => {
    if (!isAdmin) return;
    setFeedbackLoading(true);
    // 这里**不**清提示：标记成功后紧跟着就是这次刷新，一清就把刚写的「已标记」抹掉了。
    // 需要清的时候（切页签、再次操作）由调用方自己清。
    // 一次拉全量再由前端筛：反馈总量很小，来回切筛选不该每次都打一遍数据库。
    setFeedbacks(sortForReview(await fetchAdminFeedbacks(120)));
    setFeedbackLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    if (tab !== 'feedback') return;
    setFeedbackMessage('');
    void loadFeedbacks();
  }, [tab, loadFeedbacks]);

  async function markFeedback(row: FeedbackRow, status: 'open' | 'handled' | 'ignored') {
    setFeedbackMessage('');
    setFeedbackBusy(row.id);
    // 沿用输入框里显示的那个值：没动过就是原备注（见 resolveNote 的注释）
    const error = await setFeedbackStatus(
      row.id,
      status,
      resolveNote(noteDraft[row.id], row.admin_note) ?? undefined
    );
    setFeedbackBusy(null);
    if (error) {
      setFeedbackMessage(error);
      return;
    }
    const verb = status === 'open' ? '重新打开' : status === 'handled' ? '标记为已处理' : '标记为不处理';
    setFeedbackMessage(`#${row.id}「${shortCategory(row.category)}」已${verb}`);
    setNoteDraft((draft) => {
      const next = { ...draft };
      delete next[row.id];
      return next;
    });
    await loadFeedbacks();
  }

  async function changeRole(user: AdminUser, role: 'member' | 'admin') {
    setActionMessage('');
    const message = await setUserRole(user.user_id, role);
    if (message) {
      setActionMessage(message);
      return;
    }
    setActionMessage(`已将 ${user.display_name || '该用户'} 设为${role === 'admin' ? '管理员' : '普通用户'}`);
    // 重取当前页：整页 refresh 会把人从第 3 页甩回第 1 页
    await loadUsers(userPage, userQuery);
  }

  async function toggleAiControl(row: AiControlRow) {
    setControlMessage('');
    setControlBusy(row.purpose);
    const error = await setAiControl(row.purpose, !row.enabled);
    setControlBusy('');
    if (error) {
      setControlMessage(error);
      return;
    }
    setControlMessage(
      `${row.purpose === 'score' ? '评分' : '预筛'}调用已${row.enabled ? '关闭' : '开启'}，下一轮管线生效`
    );
    setAiControls(await fetchAiControlRows());
  }

  async function toggleStatus(user: AdminUser) {
    setActionMessage('');
    const next = user.status === 'active' ? 'disabled' : 'active';
    const message = await setUserStatus(user.user_id, next);
    if (message) {
      setActionMessage(message);
      return;
    }
    setActionMessage(`已${next === 'active' ? '启用' : '停用'} ${user.display_name || '该用户'}`);
    await loadUsers(userPage, userQuery);
  }

  const loadAiModels = useCallback(async () => {
    if (!isAdmin) return;
    setModelsLoading(true);
    setAiModels(await fetchAiModels());
    setModelsLoading(false);
  }, [isAdmin]);

  useEffect(() => {
    if (tab === 'models') void loadAiModels();
  }, [tab, loadAiModels]);

  const loadSourcesHealth = useCallback(async () => {
    // 不在这里判 accessToken：token 由 adminRequest 现取（缓存的那份可能已被
    // SDK 续期轮换掉），这里只判权限，免得登录态刚恢复时面板一直白着。
    if (!isAdmin) return;
    setSourcesLoading(true);
    setSourcesError('');
    try {
      const result = await adminRequest('/api/admin/sources-health');
      if (!result.ok) {
        setSourcesHealth(null);
        setSourcesError(result.message);
        return;
      }
      const { response } = result;
      const body = (await response.json().catch(() => null)) as SourcesHealth & { error?: string };
      if (!response.ok) {
        setSourcesHealth(null);
        setSourcesError(body?.error || `读取信源健康失败（HTTP ${response.status}）`);
        return;
      }
      setSourcesHealth(body);
    } catch {
      setSourcesHealth(null);
      setSourcesError('网络异常，未能读取信源健康');
    } finally {
      setSourcesLoading(false);
    }
  }, [isAdmin]);

  /** 统计待归档的孤儿稿数量（只统计，不动数据） */
  const loadOrphans = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const result = await adminRequest('/api/admin/orphans');
      if (!result.ok) return;
      const body = (await result.response.json().catch(() => null)) as
        | { count?: number; ageDays?: number }
        | null;
      if (!result.response.ok) return;
      setOrphans({ count: body?.count ?? 0, ageDays: body?.ageDays ?? 60 });
    } catch {
      // 统计失败不打扰：这里只是个清理提示，读不到就不显示数字
    }
  }, [isAdmin]);

  /** 归档孤儿稿：把超龄且 pre_filtered IS NULL 的稿件标成「已判不收录」 */
  const archiveOrphans = useCallback(async () => {
    setOrphanBusy(true);
    setOrphanMessage('');
    try {
      const result = await adminRequest('/api/admin/orphans', { method: 'POST' });
      if (!result.ok) {
        setOrphanMessage(result.message);
        return;
      }
      const body = (await result.response.json().catch(() => null)) as
        | { archived?: number; message?: string; error?: string }
        | null;
      if (!result.response.ok) {
        setOrphanMessage(body?.error || `归档失败（HTTP ${result.response.status}）`);
        return;
      }
      setOrphanMessage(body?.message || `已归档 ${body?.archived ?? 0} 条`);
      await loadOrphans();
    } catch {
      setOrphanMessage('网络异常，未能完成归档');
    } finally {
      setOrphanBusy(false);
    }
  }, [loadOrphans]);

  /**
   * 恢复一个被自动暂停的信源。
   * 服务端会再确认一次「它确实是被自动暂停的」，不去动人工停用的源。
   */
  const resumeSource = useCallback(
    async (id: string, name: string) => {
      setSourcesBusy(id);
      setSourcesMessage('');
      try {
        const result = await adminRequest('/api/admin/sources-health', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'resume', id }),
        });
        if (!result.ok) {
          setSourcesMessage(result.message);
          return;
        }
        const { response } = result;
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        if (!response.ok) {
          setSourcesMessage(body?.error || `恢复失败（HTTP ${response.status}）`);
          return;
        }
        setSourcesMessage(`已恢复「${name}」，下一轮抓取会重新尝试。`);
        await loadSourcesHealth();
      } catch {
        setSourcesMessage('网络异常，未能恢复该信源');
      } finally {
        setSourcesBusy(null);
      }
    },
    [loadSourcesHealth]
  );

  /**
   * 一次性恢复全部被自动暂停的信源。
   *
   * 2026-12-04 一次网络抖动停了 18 个政府类信源，逐个点「恢复抓取」点不完。
   * 服务端同样只挑带自动暂停标记的，人工停用的源不会被这一步拉起来。
   */
  const resumeAllSources = useCallback(async () => {
    setSourcesBusy(ALL_SOURCES_BUSY);
    setSourcesMessage('');
    try {
      const result = await adminRequest('/api/admin/sources-health', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'resume-all' }),
      });
      if (!result.ok) {
        setSourcesMessage(result.message);
        return;
      }
      const { response } = result;
      const body = (await response.json().catch(() => null)) as
        | { error?: string; resumed?: number }
        | null;
      if (!response.ok) {
        setSourcesMessage(body?.error || `批量恢复失败（HTTP ${response.status}）`);
        return;
      }
      const count = body?.resumed ?? 0;
      setSourcesMessage(
        count > 0 ? `已恢复 ${count} 个信源，下一轮抓取会重新尝试。` : '没有需要恢复的信源。'
      );
      await loadSourcesHealth();
    } catch {
      setSourcesMessage('网络异常，未能批量恢复');
    } finally {
      setSourcesBusy(null);
    }
  }, [loadSourcesHealth]);

  useEffect(() => {
    if (tab === 'sources') {
      void loadSourcesHealth();
      void loadOrphans();
    }
  }, [tab, loadSourcesHealth]);

  function resetModelForm() {
    setModelForm({ provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '', label: '', note: '' });
    setModelTest(null);
  }

  function openAddModel() {
    resetModelForm();
    setModelsMessage('');
    setAddModelOpen(true);
  }

  async function runModelTest(payload: { provider: string; baseUrl: string; model: string; apiKey: string }) {
    setModelTest(null);
    if (!payload.apiKey.trim()) {
      setModelTest({ ok: false, text: '先填 API Key 再测试' });
      return;
    }
    setModelBusy('test');
    const result = await testAiModel(
      { provider: payload.provider, baseUrl: payload.baseUrl, model: payload.model, apiKey: payload.apiKey },
      accessToken
    );
    setModelBusy('');
    setModelTest(
      result.ok
        ? { ok: true, text: `连接成功 · ${result.model} · ${result.latencyMs} ms${result.sample ? ` · 回显「${result.sample}」` : ''}` }
        : { ok: false, text: result.error }
    );
  }

  async function addModel() {
    setModelsMessage('');
    if (!modelForm.label.trim()) { setModelsMessage('给这个模型起个名字，方便在列表里认出来'); return; }
    if (!modelForm.model.trim()) { setModelsMessage('请填写模型名称'); return; }
    if (!modelForm.apiKey.trim()) { setModelsMessage('请填写 API Key'); return; }
    if (!modelForm.baseUrl.trim()) { setModelsMessage('请填写接口地址（base_url）'); return; }
    setModelBusy('create');
    const error = await createAiModel({
      label: modelForm.label.trim(),
      provider: modelForm.provider,
      baseUrl: modelForm.baseUrl.trim(),
      model: modelForm.model.trim(),
      apiKey: modelForm.apiKey.trim(),
      note: modelForm.note.trim(),
    });
    setModelBusy('');
    if (error) { setModelsMessage(error); return; }
    setModelsMessage(`已添加「${modelForm.label.trim()}」，管线下一轮会读取最新配置`);
    setAddModelOpen(false);
    resetModelForm();
    await loadAiModels();
  }

  async function toggleModelFlag(row: AiModelRow, patch: { is_active?: boolean; is_default?: boolean }) {
    setModelsMessage('');
    setModelBusy(`toggle:${row.id}`);
    const error = await setAiModel(
      row.id,
      patch.is_active ?? row.is_active,
      patch.is_default ?? row.is_default
    );
    setModelBusy('');
    if (error) { setModelsMessage(error); return; }
    await loadAiModels();
  }

  async function removeModelRow(row: AiModelRow) {
    if (!window.confirm(`删除「${row.label}」？删除后如果它是默认模型，管线会回落到环境变量里的配置。`)) return;
    setModelsMessage('');
    setModelBusy(`delete:${row.id}`);
    const error = await deleteAiModel(row.id);
    setModelBusy('');
    if (error) { setModelsMessage(error); return; }
    setModelsMessage(`已删除「${row.label}」`);
    await loadAiModels();
  }

  async function testSavedModel(row: AiModelRow) {
    setModelsMessage('');
    setModelTest(null);
    setModelBusy(`test:${row.id}`);
    const result = await testAiModel({ id: row.id }, accessToken);
    setModelBusy('');
    setModelTest(
      result.ok
        ? { ok: true, text: `「${row.label}」连接正常 · ${result.latencyMs} ms` }
        : { ok: false, text: `「${row.label}」${result.error}` }
    );
  }

  async function tryRecovery() {
    setRecoveryBusy(true);
    setRecoveryMessage('');
    const error = await claimAdminWhenOrphaned(recoveryCode.trim());
    if (error) {
      setRecoveryBusy(false);
      setRecoveryMessage(error);
      return;
    }
    setRecoveryMessage('已把当前账号设为管理员，正在重新加载权限…');
    setClaimCode('');
    await refreshProfile();
    setRecoveryBusy(false);
  }

  // ── 邀请码 ──

  const loadInvites = useCallback(async () => {
    if (!isAdmin) return;
    setInvitesLoading(true);
    setInvites(await fetchInvites());
    setInvitesLoading(false);
  }, [isAdmin]);

  async function handleCreateInvite() {
    setInviteBusy(true);
    setInviteMessage('');
    setCreatedInvite(null);
    const result = await createInvite(inviteRole, inviteNote.trim(), inviteDays);
    setInviteBusy(false);
    if (!result.ok) {
      setInviteMessage(result.message);
      return;
    }
    setCreatedInvite(result.invite);
    setInviteNote('');
    setInviteMessage('邀请码已生成。明文只显示这一次，关掉这一段就找不回来了。');
    await loadInvites();
  }

  async function handleRevokeInvite(row: Invite) {
    setInviteBusy(true);
    setInviteMessage('');
    const error = await revokeInvite(row.id);
    setInviteBusy(false);
    if (error) {
      setInviteMessage(error);
      return;
    }
    setInviteMessage(`已撤销尾号 ${row.code_hint} 的邀请码`);
    await loadInvites();
  }

  async function copyCreatedInvite() {
    if (!createdInvite) return;
    try {
      await navigator.clipboard.writeText(createdInvite.code);
      setInviteMessage('已复制到剪贴板，发给对方即可。');
    } catch {
      setInviteMessage('浏览器不允许自动复制，请手动选中上面的邀请码。');
    }
  }

  async function handleSetRecoveryCode() {
    const code = newRecoveryCode.trim();
    if (code.length < 8) {
      setRecoverySetMessage('恢复码至少 8 位，太短容易被猜到。');
      return;
    }
    setRecoverySetBusy(true);
    setRecoverySetMessage('');
    const error = await setRecoveryCode(code);
    setRecoverySetBusy(false);
    if (error) {
      setRecoverySetMessage(error);
      return;
    }
    setNewRecoveryCode('');
    setRecoverySetMessage('恢复码已更新。请自己另外存一份——这里只存哈希，忘了就只能重设。');
  }

  /** 登录方式：库里记录过就用它，没有才按 uid 前缀兜底。 */
  function loginMethodLabel(user: AdminUser): string {
    const recorded = user.last_login_method;
    if (recorded) return LOGIN_METHOD_LABELS[recorded] || recorded;
    const id = user.user_id || '';
    if (id.startsWith('wb:')) return LOGIN_METHOD_LABELS.workbuddy;
    if (id.startsWith('wx:') || id.startsWith('wu:')) return LOGIN_METHOD_LABELS.wechat;
    return '未记录';
  }

  // 邀请码只在切到「用户与权限」时才拉，避免每次进后台都多打一次库
  useEffect(() => {
    if (tab === 'users') void loadInvites();
  }, [tab, loadInvites]);

  const feedbackCounts = countByStatus(feedbacks);
  const openFeedback = feedbackCounts.open;
  const visibleFeedbacks =
    feedbackFilter === 'all' ? feedbacks : feedbacks.filter((row) => (row.status || 'open') === feedbackFilter);

  const rail = (
    <>
      <section className="rail-card">
        <span className="rail-kicker"><ShieldCheck size={13} /> 管理员权限</span>
        <p>可查看全站浏览量、点赞与用户活跃度，管理用户角色与账号状态。</p>
      </section>
      <section className="rail-card">
        <span className="rail-kicker">统计口径</span>
        <ul className="rail-list">
          <li>浏览：同一浏览器同一文章每天记 1 次</li>
          <li>今日：北京时间当日 00:00 起</li>
          <li>数据仅覆盖本站站内阅读与互动</li>
        </ul>
      </section>
      <section className="rail-card">
        <span className="rail-kicker">AI 运营</span>
        <p>「模型参与率」是假象与真相的分界线：它掉到 0，说明这一轮全是规则兜底，内容照常更新但 AI 没出力。</p>
      </section>
    </>
  );

  return (
    <AppShell rail={rail} wide>
      <header className="page-intro">
        <p className="page-eyebrow">Admin console</p>
        <h1 className="page-title">管理后台</h1>
        <p className="page-description">看看用户最近在读什么、哪些内容被点赞，以及账号权限是否需要调整。</p>
      </header>

      {authLoading ? (
        <p className="auth-loading">正在检查管理员权限…</p>
      ) : !session ? (
        <div className="account-empty">
          <h2>需要管理员登录</h2>
          <p>管理后台只对管理员账号开放。</p>
          <button type="button" className="auth-submit" onClick={openLogin}>登录</button>
          <Link href="/login?mode=admin" className="auth-text-link">前往管理员入口</Link>
        </div>
      ) : !isAdmin ? (
        <div className="account-empty">
          <h2>当前账号没有管理员权限</h2>
          <p>{profile?.display_name || session.user.name || '当前用户'} 是普通用户。如需管理权限，请联系站点负责人调整。</p>
          <Link href="/account" className="auth-submit">返回我的主页</Link>

          <div className="admin-recovery">
            <h3>站点已经没有人能进后台？</h3>
            <p>
              如果原来那位管理员账号丢了、或者被误停用，可以用<strong>恢复码</strong>把当前登录的这个账号补成管理员。
              只有当站点上一个在职管理员都不剩时才会生效；只要还有管理员，这里输入什么都不起作用。
              恢复码由管理员事先在下方设定，没有设定过就用不了——这一点是有意的，免得谁注册个账号就能接管站点。
            </p>
            <input
              type="password"
              className="admin-recovery-input"
              value={recoveryCode}
              onChange={(event) => setClaimCode(event.target.value)}
              placeholder="输入恢复码"
              autoComplete="off"
              aria-label="恢复码"
            />
            <button type="button" className="admin-mini" onClick={() => void tryRecovery()} disabled={recoveryBusy}>
              {recoveryBusy ? '检查中…' : '检查并恢复管理员权限'}
            </button>
            {recoveryMessage && <p className="admin-recovery-msg">{recoveryMessage}</p>}
          </div>
        </div>
      ) : (
        <>
          <div className="admin-toolbar">
            <div className="admin-tabs" role="tablist">
              <button type="button" className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
                <BarChart3 size={14} /> 概览
              </button>
              <button type="button" className={tab === 'sources' ? 'active' : ''} onClick={() => setTab('sources')}>
                <Database size={14} /> 信源健康
              </button>
              <button type="button" className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>
                <Users size={14} /> 用户
              </button>
              <button type="button" className={tab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>
                <Eye size={14} /> 内容表现
              </button>
              <button type="button" className={tab === 'ai' ? 'active' : ''} onClick={() => setTab('ai')}>
                <Bot size={14} /> AI 运营
              </button>
              <button type="button" className={tab === 'models' ? 'active' : ''} onClick={() => setTab('models')}>
                <Bot size={14} /> AI 接入
              </button>
              <button type="button" className={tab === 'feedback' ? 'active' : ''} onClick={() => setTab('feedback')}>
                <MessageSquare size={14} /> 反馈
                {openFeedback > 0 && <em className="admin-tab-dot">{openFeedback}</em>}
              </button>
              <button type="button" className={tab === 'audit' ? 'active' : ''} onClick={() => setTab('audit')}>
                <ScrollText size={14} /> 审计
              </button>
            </div>
            <button
              type="button"
              className="admin-refresh"
              onClick={() => {
                void refresh();
                void loadUsers(userPage, userQuery);
                if (tab === 'ai') void loadAiUsage();
                if (tab === 'feedback') void loadFeedbacks();
                if (tab === 'models') void loadAiModels();
                if (tab === 'sources') {
      void loadSourcesHealth();
      void loadOrphans();
    }
              }}
              disabled={loading || aiLoading || feedbackLoading || usersLoading}
            >
              <RefreshCw size={14} className={loading || aiLoading || feedbackLoading || usersLoading ? 'spin' : ''} />{' '}
              {loading || aiLoading || feedbackLoading || usersLoading ? '刷新中' : '刷新数据'}
            </button>
          </div>

          {error && <p className="auth-error">{error}</p>}
          {actionMessage && <p className="auth-info">{actionMessage}</p>}

          {tab === 'overview' && (
            <>
              <section className="admin-metrics">
                <article><span><Users size={14} /> 注册用户</span><strong>{overview?.users ?? '—'}</strong><small>近 7 日活跃 {overview?.active_users_7d ?? '—'}</small></article>
                <article><span><Eye size={14} /> 今日浏览</span><strong>{overview?.views_today ?? '—'}</strong><small>近 7 日 {overview?.views_7d ?? '—'}</small></article>
                <article><span><Heart size={14} /> 累计点赞</span><strong>{overview?.likes_total ?? '—'}</strong><small>近 7 日 {overview?.likes_7d ?? '—'}</small></article>
                <article><span><Activity size={14} /> 累计浏览</span><strong>{overview?.views_total ?? '—'}</strong><small>站内文章阅读</small></article>
              </section>

              <div className="admin-grid">
                <section className="admin-block">
                  <div className="admin-block-head">
                    <div><span className="rail-kicker">Top reads</span><h2>最近大家在读</h2></div>
                    <span className="admin-block-note">近 {days} 天</span>
                  </div>
                  {top.length === 0 ? (
                    <p className="account-empty-text">暂无浏览数据。文章被打开后，这里会按阅读量排序。</p>
                  ) : (
                    <div className="admin-table-wrap">
                      <table className="admin-table">
                        <thead><tr><th>文章</th><th>浏览</th><th>点赞</th><th>最近阅读</th></tr></thead>
                        <tbody>
                          {top.map((item, index) => (
                            <tr key={item.article_id}>
                              <td>
                                <Link href={`/article/${item.article_id}`} className="admin-article-link">
                                  <span>{String(index + 1).padStart(2, '0')}</span>
                                  {item.article_title}
                                </Link>
                              </td>
                              <td>{item.view_count}</td>
                              <td>{item.like_count}</td>
                              <td>{formatTime(item.last_viewed_at)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="admin-block">
                  <div className="admin-block-head">
                    <div><span className="rail-kicker">Live activity</span><h2>最近动作</h2></div>
                  </div>
                  {activity.length === 0 ? (
                    <p className="account-empty-text">暂无动作记录。</p>
                  ) : (
                    <ul className="admin-activity">
                      {activity.map((item, index) => (
                        <li key={`${item.kind}-${item.article_id}-${index}`}>
                          <span className={`admin-activity-kind ${item.kind === '点赞' ? 'is-like' : ''}`}>{item.kind}</span>
                          <div>
                            <Link href={`/article/${item.article_id}`}>{item.article_title}</Link>
                            <small>{item.actor} · {formatTime(item.created_at)}</small>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </>
          )}

          {tab === 'sources' && (
            <section className="admin-block">
              <div className="admin-block-head">
                <div>
                  <span className="rail-kicker">Source health</span>
                  <h2>信源健康</h2>
                </div>
                <span className={`content-proof ${sourcesHealth && sourcesHealth.failed ? 'review-tag' : ''}`}>
                  {sourcesLoading ? '读取中…' : sourcesHealth && sourcesHealth.failed ? `${sourcesHealth.failed} 个需关注` : '运行正常'}
                </span>
              </div>

              <p className="feedback-intro">
                抓取失败或超过 2 小时未更新的来源会在这里显示。文章数量为 0 不等于抓取失败——
                有的信源本来就更得慢，只有 last_fetch_status = error 才算失败。
                这块以前挂在公开的 About 页，现在只有管理员能看到。
              </p>

              {sourcesError && <p className="auth-error">{sourcesError}</p>}

              {!sourcesError && sourcesHealth && (
                <>
                  <div className="admin-metrics">
                    <article>
                      <span><Database size={14} /> 在采信源</span>
                      <strong>{formatNumber(sourcesHealth.total)}</strong>
                      <small>启用中的来源总数</small>
                    </article>
                    <article>
                      <span><Check size={14} /> 正常来源</span>
                      <strong>{formatNumber(sourcesHealth.healthy)}</strong>
                      <small>最近一次抓取成功</small>
                    </article>
                    <article>
                      <span><AlertTriangle size={14} /> 抓取失败</span>
                      <strong>{formatNumber(sourcesHealth.failed)}</strong>
                      <small>连续失败会排在最前</small>
                    </article>
                    <article>
                      <span><Timer size={14} /> 超过 2 小时</span>
                      <strong>{formatNumber(sourcesHealth.stale)}</strong>
                      <small>长时间没跑过</small>
                    </article>
                  </div>

                  {sourcesHealth.failedSources.length === 0 ? (
                    <p className="account-empty-text" style={{ marginTop: 16 }}>
                      当前没有抓取失败的来源，抓取链路运行正常。
                    </p>
                  ) : (
                    <div className="admin-table-wrap" style={{ marginTop: 16 }}>
                      <table className="admin-table">
                        <thead>
                          <tr><th>信源</th><th>连续失败</th><th>最近抓取</th></tr>
                        </thead>
                        <tbody>
                          {sourcesHealth.failedSources.map((row) => (
                            <tr key={row.name}>
                              <td><strong>{row.name}</strong></td>
                              <td className="ai-error-cell">{row.consecutiveFailures} 次</td>
                              <td>{row.lastFetchedAt ? formatTime(row.lastFetchedAt) : '从未成功'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {sourcesHealth.pausedSources.length > 0 && (
                    <div>
                      <div className="admin-subhead">
                        <h3>已自动暂停</h3>
                        <span>{sourcesHealth.paused} 个 · 连接层 12 次 / 内容层 5 次自动停用</span>
                        <button
                          type="button"
                          className="admin-mini"
                          disabled={sourcesBusy !== null}
                          onClick={() => void resumeAllSources()}
                        >
                          {sourcesBusy === ALL_SOURCES_BUSY ? '恢复中…' : '全部恢复'}
                        </button>
                      </div>
                      <p className="admin-hint">
                        连续失败达到阈值后自动停用，避免在坏掉的源上反复重试、把错误内容放大。
                        停掉的源不会永久放弃：抓取脚本按指数退避（1h→2h→4h→8h→24h）定期放行一次
                        试探，成功即自动恢复；下面这个按钮则是立刻全部放行。
                        只作用于自动暂停的源，不会动人工停用的。
                      </p>
                      {sourcesMessage && <p className="admin-hint">{sourcesMessage}</p>}
                      <div className="admin-table-wrap">
                        <table className="admin-table">
                          <thead>
                            <tr><th>信源</th><th>失败次数</th><th>最近错误</th><th>操作</th></tr>
                          </thead>
                          <tbody>
                            {sourcesHealth.pausedSources.map((row) => (
                              <tr key={row.id}>
                                <td><strong>{row.name}</strong></td>
                                <td className="ai-error-cell">{row.consecutiveFailures} 次</td>
                                <td>{row.lastError || '—'}</td>
                                <td>
                                  <button
                                    type="button"
                                    className="admin-mini"
                                    disabled={sourcesBusy === row.id}
                                    onClick={() => void resumeSource(row.id, row.name)}
                                  >
                                    {sourcesBusy === row.id ? '恢复中…' : '恢复抓取'}
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}

              {!sourcesError && !sourcesHealth && sourcesLoading && (
                <p className="auth-loading">正在汇总信源抓取状态…</p>
              )}

              <div className="admin-orphans">
                <div>
                  <span className="rail-kicker">Orphan drafts</span>
                  <h3>孤儿稿归档</h3>
                  <p>
                    预筛只处理 <code>pre_filtered IS NULL</code> 的稿件。历史上有少数稿件永远停在这个状态，
                    既不会被收录也不会被判为不相关，却一直算在待复核队列里，导致后台数字和实际能处理的量对不上。
                  </p>
                  <p>
                    归档只处理超过 <strong>{orphans?.ageDays ?? 60} 天</strong> 的那些：标成
                    「已判不收录」，行本身保留，需要回溯时还在。
                  </p>
                </div>
                <div className="admin-orphans-action">
                  <strong>{orphans ? orphans.count : '—'}</strong>
                  <span>条待归档</span>
                  <button
                    type="button"
                    className="admin-mini"
                    disabled={orphanBusy || !orphans || orphans.count === 0}
                    onClick={() => void archiveOrphans()}
                  >
                    {orphanBusy ? '归档中…' : '立即归档'}
                  </button>
                  {orphanMessage && <p className="admin-hint">{orphanMessage}</p>}
                </div>
              </div>
            </section>
          )}

          {tab === 'users' && (
            <>
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Users</span><h2>用户与权限</h2></div>
                <span className="admin-block-note">
                  {usersLoading ? '读取中…' : `共 ${userTotal} 人`}
                </span>
              </div>

              <form
                className="admin-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  setUserPage(1); // 换搜索词必须回到第 1 页，否则可能停在一个不存在的页
                  setUserQuery(userSearchDraft.trim());
                }}
              >
                <input
                  type="search"
                  value={userSearchDraft}
                  onChange={(event) => setUserSearchDraft(event.target.value)}
                  placeholder="按昵称、邮箱、手机号或机构搜索"
                  aria-label="搜索用户"
                />
                <button type="submit" className="admin-mini">搜索</button>
                {userQuery && (
                  <button
                    type="button"
                    className="admin-mini"
                    onClick={() => {
                      setUserSearchDraft('');
                      setUserPage(1);
                      setUserQuery('');
                    }}
                  >
                    清除
                  </button>
                )}
              </form>

              {users.length === 0 ? (
                <p className="account-empty-text">
                  {userQuery
                    ? `没有匹配「${userQuery}」的用户。`
                    : '还没有用户登录过。'}
                </p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table admin-table--users">
                    <thead><tr><th>用户</th><th>联系方式</th><th>登录方式</th><th>角色</th><th>状态</th><th>阅读 / 点赞</th><th>最近登录</th><th>操作</th></tr></thead>
                    <tbody>
                      {users.map((user) => (
                        <tr key={user.user_id}>
                          <td>
                            <strong>{user.display_name || '未命名用户'}</strong>
                            <small>{user.org || '未填写机构'}</small>
                          </td>
                          <td>{maskPhone(user.phone) !== '—' ? maskPhone(user.phone) : maskEmail(user.email)}</td>
                          <td>{loginMethodLabel(user)}</td>
                          <td>
                            <select
                              value={user.role}
                              onChange={(event) => changeRole(user, event.target.value as 'member' | 'admin')}
                              disabled={user.user_id === session.user.id}
                            >
                              <option value="member">普通用户</option>
                              <option value="admin">管理员</option>
                            </select>
                          </td>
                          <td>
                            <span className={`admin-status ${user.status === 'active' ? 'is-active' : user.status === 'pending' ? 'is-pending' : 'is-disabled'}`}>
                              {user.status === 'active' ? '正常' : user.status === 'pending' ? '待激活' : '已停用'}
                            </span>
                          </td>
                          <td>{user.view_count} / {user.like_count}</td>
                          <td>{formatTime(user.last_seen_at)}</td>
                          <td>
                            <button
                              type="button"
                              className={`admin-mini ${user.status === 'active' ? 'is-danger' : ''}`}
                              onClick={() => toggleStatus(user)}
                              disabled={user.user_id === session.user.id}
                            >
                              {user.status === 'active' ? '停用' : '启用'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="admin-pager">
                <span className="admin-pager-info">{describePage(userPage, userTotal, userPageSize)}</span>
                <div className="admin-pager-controls">
                  <select
                    value={userPageSize}
                    onChange={(event) => {
                      setUserPageSize(Number(event.target.value));
                      setUserPage(1);
                    }}
                    aria-label="每页条数"
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={size} value={size}>每页 {size} 条</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="admin-mini"
                    disabled={!hasPrev(userPage, userTotal, userPageSize) || usersLoading}
                    onClick={() => setUserPage((page) => Math.max(1, page - 1))}
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    className="admin-mini"
                    disabled={!hasNext(userPage, userTotal, userPageSize) || usersLoading}
                    onClick={() => setUserPage((page) => page + 1)}
                  >
                    下一页
                  </button>
                </div>
              </div>

              <div className="admin-permission-note">
                <h3>权限边界</h3>
                <p><strong>普通用户</strong>：浏览公开内容、点赞、查看自己的阅读记录与资料。</p>
                <p><strong>管理员</strong>：在普通用户权限之上，查看全站浏览与点赞统计、用户列表、调整角色与启停账号、生成邀请码。</p>
                <p>所有管理员接口都在数据库函数内再次校验身份；首个登录账号自动成为管理员，之后新注册账号一律是「待激活」，需要邀请码才能转正。</p>
              </div>
            </section>

            <section className="admin-block admin-invites">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Invites</span><h2>邀请码</h2></div>
                <span className="admin-block-note">新注册默认「待激活」，凭码转正</span>
              </div>

              <p className="admin-invite-intro">
                站点不开放自由注册：任何人第一次登录只会拿到一个<strong>待激活</strong>账号——能看公开内容，但点赞、改资料、进后台这些都写不进去
                （数据库的行级权限只放行「正常」状态的账号）。把下面生成的邀请码给对方，他登录后在「我的」页面填码即可激活。
                码在库里只存了哈希，明文只出现这一次；管理员可以随时撤销尚未使用的码。
              </p>

              <div className="admin-invite-form">
                <label>
                  <span>授予角色</span>
                  <select
                    value={inviteRole}
                    onChange={(event) => setInviteRole(event.target.value as 'member' | 'admin')}
                    disabled={inviteBusy}
                  >
                    <option value="member">普通用户</option>
                    <option value="admin">管理员</option>
                  </select>
                </label>
                <label>
                  <span>备注（谁在用）</span>
                  <input
                    type="text"
                    value={inviteNote}
                    onChange={(event) => setInviteNote(event.target.value)}
                    placeholder="例如：张三 / 某保理公司法务"
                    maxLength={60}
                  />
                </label>
                <label>
                  <span>有效期（天）</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={inviteDays}
                    onChange={(event) => setInviteDays(Number(event.target.value) || 7)}
                  />
                </label>
                <button
                  type="button"
                  className="admin-mini"
                  onClick={() => void handleCreateInvite()}
                  disabled={inviteBusy}
                >
                  {inviteBusy ? '处理中…' : '生成邀请码'}
                </button>
              </div>

              {createdInvite && (
                <div className="admin-invite-created">
                  <div>
                    <span className="rail-kicker">明文只显示这一次 · 关掉就找不回来</span>
                    <code>{createdInvite.code}</code>
                    <small>
                      {createdInvite.role === 'admin' ? '管理员' : '普通用户'}
                      {createdInvite.expires_at ? ` · 有效期至 ${formatDay(createdInvite.expires_at)}` : ' · 长期有效'}
                    </small>
                  </div>
                  <button type="button" className="admin-mini" onClick={() => void copyCreatedInvite()}>复制</button>
                </div>
              )}

              {inviteMessage && <p className="admin-recovery-msg">{inviteMessage}</p>}

              {invites.length === 0 ? (
                <p className="account-empty-text">
                  {invitesLoading ? '读取中…' : '还没有生成过邀请码。'}
                </p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr><th>尾号</th><th>角色</th><th>备注</th><th>状态</th><th>有效期至</th><th>使用人</th><th>创建</th><th>操作</th></tr>
                    </thead>
                    <tbody>
                      {invites.map((row) => {
                        const meta = INVITE_STATE_META[row.state] || INVITE_STATE_META.revoked;
                        return (
                          <tr key={row.id}>
                            <td><code>…{row.code_hint}</code></td>
                            <td>{row.role === 'admin' ? '管理员' : '普通用户'}</td>
                            <td>{row.note || '—'}</td>
                            <td><span className={`admin-status ${meta.className}`}>{meta.label}</span></td>
                            <td>{formatDay(row.expires_at)}</td>
                            <td>{row.used_by_name || (row.used_by ? '已兑换' : '—')}</td>
                            <td>{formatTime(row.created_at)}</td>
                            <td>
                              <button
                                type="button"
                                className="admin-mini is-danger"
                                disabled={row.state !== 'active' || inviteBusy}
                                onClick={() => {
                                  if (window.confirm(`撤销尾号 ${row.code_hint} 的邀请码？撤销后对方就兑换不了了。`)) {
                                    void handleRevokeInvite(row);
                                  }
                                }}
                              >
                                撤销
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="admin-block admin-recovery-set">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Recovery</span><h2>恢复码</h2></div>
                <span className="admin-block-note">仅在全部管理员失效时才用得上</span>
              </div>
              <p className="admin-invite-intro">
                站点所有管理员都进不来的时候，需要有人把权限捡回来。恢复码就是那唯一一把备用钥匙：设定之后，任何人都能点「检查并恢复管理员权限」，
                但只有输对恢复码的那个账号会被提权。库里只存哈希，看不到原文；长期不用可以随时在这里换一个新的。
                建议存在密码管理器里，别和邀请码混在一起。
              </p>
              <div className="admin-invite-form">
                <label>
                  <span>新恢复码（至少 8 位）</span>
                  <input
                    type="password"
                    value={newRecoveryCode}
                    onChange={(event) => setNewRecoveryCode(event.target.value)}
                    placeholder="自己起一串，例如 12 位以上随机字符"
                    autoComplete="new-password"
                  />
                </label>
                <button
                  type="button"
                  className="admin-mini"
                  onClick={() => void handleSetRecoveryCode()}
                  disabled={recoverySetBusy}
                >
                  {recoverySetBusy ? '保存中…' : '设定恢复码'}
                </button>
              </div>
              {recoverySetMessage && <p className="admin-recovery-msg">{recoverySetMessage}</p>}
            </section>
            </>
          )}

          {tab === 'content' && (
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Content performance</span><h2>内容表现</h2></div>
                <div className="admin-range">
                  <button type="button" className={days === 7 ? 'active' : ''} onClick={() => setDays(7)}>近 7 天</button>
                  <button type="button" className={days === 30 ? 'active' : ''} onClick={() => setDays(30)}>近 30 天</button>
                </div>
              </div>

              <section className="admin-block">
                <div className="admin-block-head">
                  <div><span className="rail-kicker">Switches</span><h2>模型调用开关</h2></div>
                  <span className="admin-block-note">下一轮管线生效 · 关掉即不再消耗额度</span>
                </div>
                {aiControls.length === 0 ? (
                  <p className="account-empty-text">没有读到开关配置。</p>
                ) : (
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead><tr><th>用途</th><th>当前</th><th>最后变更</th><th>操作</th></tr></thead>
                      <tbody>
                        {aiControls.map((row) => (
                          <tr key={row.purpose}>
                            <td>
                              <strong>{PURPOSE_LABELS[row.purpose] || row.purpose}</strong>
                              <small>
                                {row.purpose === 'score'
                                  ? '对通过预筛的文章做五维打分'
                                  : row.purpose === 'pre_filter'
                                    ? '批量判断标题是否属于本行业'
                                    : ''}
                              </small>
                            </td>
                            <td>
                              <span className={`admin-status ${row.enabled ? 'is-active' : 'is-disabled'}`}>
                                {row.enabled ? '开启' : '已关闭'}
                              </span>
                            </td>
                            <td>{formatTime(row.updated_at)}</td>
                            <td>
                              <button
                                type="button"
                                className={`admin-mini ${row.enabled ? 'is-danger' : ''}`}
                                onClick={() => toggleAiControl(row)}
                                disabled={controlBusy === row.purpose}
                              >
                                {controlBusy === row.purpose ? '保存中' : row.enabled ? '关闭' : '开启'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {controlMessage && <p className="auth-info">{controlMessage}</p>}
                <div className="admin-permission-note">
                  <h3>关掉之后会发生什么</h3>
                  <p>
                    关掉是「不发请求」，不是「这一步不跑」：预筛回到规则判定，评分回到规则打分，
                    文章照常入库，只是分数质量下降，token 消耗归零。
                  </p>
                  <p>
                    「探活」故意不设开关——它每次只发一个极小请求，却是唯一能在模型挂掉当天就发现的手段。
                    关掉它等于自愿回到「两周没人发现」的状态。
                  </p>
                  <p>管线每轮开始读一次开关，改动从下一轮起生效，正在进行的那一轮不受影响。</p>
                </div>
              </section>
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead><tr><th>文章</th><th>浏览</th><th>点赞</th><th>点赞率</th><th>最近阅读</th></tr></thead>
                  <tbody>
                    {top.map((item, index) => (
                      <tr key={item.article_id}>
                        <td><Link href={`/article/${item.article_id}`} className="admin-article-link"><span>{String(index + 1).padStart(2, '0')}</span>{item.article_title}</Link></td>
                        <td>{item.view_count}</td>
                        <td>{item.like_count}</td>
                        <td>{item.view_count > 0 ? `${Math.round((item.like_count / item.view_count) * 100)}%` : '—'}</td>
                        <td>{formatTime(item.last_viewed_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {tab === 'ai' && (
            <>
              <div className="admin-block-head" style={{ marginBottom: 14 }}>
                <div>
                  <span className="rail-kicker">AI operations</span>
                  <h2>AI 在做什么、花了多少</h2>
                </div>
                <div className="admin-range">
                  <button type="button" className={days === 7 ? 'active' : ''} onClick={() => setDays(7)}>近 7 天</button>
                  <button type="button" className={days === 30 ? 'active' : ''} onClick={() => setDays(30)}>近 30 天</button>
                </div>
              </div>

              {aiError && (
                <div className="ai-note" style={{ borderColor: 'var(--red)' }}>
                  <strong>无法读取 AI 运营数据</strong>
                  <span> {aiError}</span>
                  <div style={{ marginTop: 10 }}>
                    <button
                      type="button"
                      className="admin-mini"
                      disabled={aiLoading}
                      onClick={() => void loadAiUsage()}
                    >
                      <RefreshCw size={13} /> {aiLoading ? '重试中…' : '重新加载'}
                    </button>
                  </div>
                </div>
              )}

              {!aiError && aiUsage && !aiUsage.ready && (
                <div className="ai-note">
                  <strong>还没有用量数据。</strong>{aiUsage.hint}
                </div>
              )}

              {!aiError && !aiUsage && aiLoading && <p className="auth-loading">正在汇总近 {days} 天的模型调用…</p>}

              {!aiError && aiUsage && (
                <>
                  {/* 今日预算闸：只看 pipeline_runs.metrics.ai，与记账表是否建好无关 */}
                  <section className={`ai-budget${aiUsage.budget.exceeded ? ' is-over' : ''}`}>
                    <div className="ai-budget-head">
                      <span className="rail-kicker">Budget</span>
                      <strong>今日模型预算</strong>
                      <span className="ai-budget-val">
                        {aiUsage.budget.hasData ? formatTokens(aiUsage.budget.totalTokens) : '暂无数据'}
                        {aiUsage.budget.limit > 0 ? ` / ${formatTokens(aiUsage.budget.limit)}` : ''}
                      </span>
                    </div>
                    {aiUsage.budget.limit > 0 ? (
                      <span className="ai-budget-track">
                        <i
                          style={{
                            width: `${Math.min(
                              100,
                              Math.max(
                                (aiUsage.budget.totalTokens / aiUsage.budget.limit) * 100,
                                aiUsage.budget.hasData ? 1.5 : 0,
                              ),
                            )}%`,
                          }}
                        />
                      </span>
                    ) : null}
                    <p className="ai-budget-note">
                      {aiUsage.budget.limit > 0
                        ? aiUsage.budget.exceeded
                          ? '已达上限：本轮起的 LLM 环节自动改成规则兜底，出刊不受影响，次日零点重新计数。'
                          : `今日 ${formatNumber(aiUsage.budget.runs)} 轮已记录用量，超限后 LLM 环节自动跳过（预算闸可用环境变量 AI_DAILY_TOKEN_LIMIT 调整）。`
                        : `预算闸已关闭（AI_DAILY_TOKEN_LIMIT=0），模型调用不受日限额约束。`}
                    </p>
                  </section>

                  <section className="admin-metrics">
                    <article>
                      <span><Bot size={14} /> 模型调用</span>
                      <strong>{aiUsage.usage ? formatNumber(aiUsage.usage.current.calls) : '—'}</strong>
                      <DeltaBadge value={aiUsage.usage?.growth.calls ?? null} />
                    </article>
                    <article>
                      <span><AlertTriangle size={14} /> 失败率</span>
                      <strong>{aiUsage.usage ? `${aiUsage.usage.current.failureRate}%` : '—'}</strong>
                      <small>{aiUsage.usage ? `${aiUsage.usage.current.failures} 次失败 / ${aiUsage.usage.current.calls} 次调用` : '无数据'}</small>
                    </article>
                    <article>
                      <span><Coins size={14} /> Token 消耗</span>
                      <strong>{aiUsage.usage ? formatTokens(aiUsage.usage.current.totalTokens) : '—'}</strong>
                      <small>{aiUsage.usage ? `输入 ${formatTokens(aiUsage.usage.current.promptTokens)} · 输出 ${formatTokens(aiUsage.usage.current.completionTokens)}` : '无数据'}</small>
                    </article>
                    <article>
                      <span><Timer size={14} /> 平均延迟</span>
                      <strong>{aiUsage.usage ? `${formatNumber(aiUsage.usage.current.avgLatencyMs)} ms` : '—'}</strong>
                      <small>
                        {aiUsage.usage
                          ? `${aiUsage.source === 'runs' ? '峰值' : 'P95'} ${formatNumber(aiUsage.usage.current.p95LatencyMs)} ms`
                          : '无数据'}
                      </small>
                    </article>
                  </section>

                  {aiUsage.source === 'runs' && (
                    <p className="ai-budget-note">
                      用量来自每轮管线的汇总（<code>pipeline_runs.metrics.ai</code>）：调用量、token、失败率与延迟都准，
                      精度到「轮」；逐次调用的时间戳要等内容库建好 <code>ai_calls</code> 表之后才有。延迟那栏给的是各轮峰值，
                      不是严格分位数。
                    </p>
                  )}

                  <div className="ai-diag">
                    <section className="admin-block">
                      <div className="admin-block-head">
                        <div><span className="rail-kicker">Funnel</span><h2>近 {days} 天选稿漏斗</h2></div>
                        <span className="admin-block-note">入库 {formatNumber(aiUsage.content.funnel.total)} 篇</span>
                      </div>
                      <div className="ai-funnel">
                        {(() => {
                          const f = aiUsage.content.funnel;
                          const base = Math.max(f.total, 1);
                          const rows = [
                            { label: '入库', value: f.total, cls: '' },
                            { label: '规则淘汰', value: f.rejected, cls: 'is-reject' },
                            { label: '待定', value: f.pending, cls: 'is-pending' },
                            { label: '入选', value: f.selected, cls: 'is-selected' },
                          ];
                          return rows.map((row) => (
                            <div key={row.label} className={`ai-funnel-row ${row.cls}`}>
                              <em>{row.label}</em>
                              <span className="ai-funnel-track"><i style={{ width: `${Math.max((row.value / base) * 100, row.value > 0 ? 1.5 : 0)}%` }} /></span>
                              <span className="ai-funnel-val">{formatNumber(row.value)}</span>
                            </div>
                          ));
                        })()}
                      </div>
                      <p className="account-empty-text" style={{ marginTop: 14 }}>
                        留下 {aiUsage.content.funnel.keptRate}%，最终入选 {aiUsage.content.funnel.selectedRate}%。
                        规则淘汰发生在调用模型之前——它省下的钱，就是这一栏左边的数字。
                      </p>
                    </section>

                    <section className="admin-block">
                      <div className="admin-block-head">
                        <div><span className="rail-kicker">Scoring</span><h2>评分构成与五维均值</h2></div>
                        <span className="admin-block-note">均分 {aiUsage.content.scoring.avgScore ?? '—'} / 100</span>
                      </div>
                      <div className="ai-dims">
                        {aiUsage.content.scoring.dimensions.map((dim) => (
                          <div key={dim.key} className="ai-dim-row">
                            <span>{dim.label}</span>
                            <span className="ai-dim-track">
                              <i style={{ width: `${dim.value === null ? 0 : Math.min((dim.value / 20) * 100, 100)}%` }} />
                            </span>
                            <b>{dim.value ?? '—'}</b>
                          </div>
                        ))}
                      </div>
                      <div className="admin-permission-note" style={{ marginTop: 16 }}>
                        <h3>模型参与率 {aiUsage.content.scoring.llmRate}%</h3>
                        <p>
                          已评分 {formatNumber(aiUsage.content.scoring.scored)} 篇，其中模型评分{' '}
                          {formatNumber(aiUsage.content.scoring.llm)} 篇、规则兜底{' '}
                          {formatNumber(aiUsage.content.scoring.rule)} 篇。
                        </p>
                        <p>这个数字掉下来，通常不是「模型偷懒」，而是额度、实名或密钥出了问题——先看下面的失败明细。</p>
                      </div>
                    </section>
                  </div>

                  <section className="admin-block">
                    <div className="admin-block-head">
                      <div><span className="rail-kicker">Daily volume</span><h2>逐日调用量</h2></div>
                      <span className="admin-block-note">红色为当天有失败</span>
                    </div>
                    {(() => {
                      const series = aiUsage.usage?.daily ?? [];
                      const peak = Math.max(...series.map((point) => point.calls), 1);
                      const step = Math.max(Math.ceil(series.length / 8), 1);
                      return (
                        <>
                          <div className="ai-bars">
                            {series.map((point, index) => (
                              <div
                                key={point.day}
                                className={`ai-bar ${point.failures > 0 ? 'has-fail' : ''}`}
                                title={`${point.day}：${point.calls} 次调用，${point.failures} 次失败，${formatNumber(point.totalTokens)} tokens`}
                              >
                                <i style={{ height: `${Math.max((point.calls / peak) * 100, point.calls > 0 ? 3 : 0)}%` }} />
                                {(index % step === 0 || index === series.length - 1) && <span>{point.day.slice(5)}</span>}
                              </div>
                            ))}
                          </div>
                          <div className="ai-bars-legend">
                            <span><i style={{ background: 'var(--navy)' }} />有调用</span>
                            <span><i style={{ background: 'var(--red)' }} />有失败</span>
                            <span>峰值 {formatNumber(peak)} 次/天</span>
                          </div>
                        </>
                      );
                    })()}
                  </section>

                  <div className="admin-grid">
                    <section className="admin-block">
                      <div className="admin-block-head">
                        <div><span className="rail-kicker">By purpose</span><h2>按用途拆分</h2></div>
                      </div>
                      {!aiUsage.usage || aiUsage.usage.byPurpose.length === 0 ? (
                        <p className="account-empty-text">近 {days} 天还没有模型调用记录。</p>
                      ) : (
                        <div className="admin-table-wrap">
                          <table className="admin-table">
                            <thead><tr><th>用途</th><th>调用</th><th>失败</th><th>Token</th><th>平均延迟</th></tr></thead>
                            <tbody>
                              {aiUsage.usage.byPurpose.map((row) => (
                                <tr key={row.purpose}>
                                  <td><strong>{PURPOSE_LABELS[row.purpose] || row.purpose}</strong><small>{row.purpose}</small></td>
                                  <td>{formatNumber(row.calls)}</td>
                                  <td>{row.failures > 0 ? `${row.failures}（${row.failureRate}%）` : '0'}</td>
                                  <td>{formatTokens(row.totalTokens)}</td>
                                  <td>{formatNumber(row.avgLatencyMs)} ms</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {aiUsage.usage && aiUsage.usage.byModel.length > 0 && (
                        <p className="account-empty-text" style={{ marginTop: 10 }}>
                          模型：{aiUsage.usage.byModel.map((row) => `${row.model}（${formatNumber(row.calls)} 次）`).join(' · ')}
                        </p>
                      )}
                    </section>

                    <section className="admin-block">
                      <div className="admin-block-head">
                        <div><span className="rail-kicker">Recent failures</span><h2>最近失败</h2></div>
                      </div>
                      {!aiUsage.usage || aiUsage.usage.recentFailures.length === 0 ? (
                        <p className="account-empty-text">这段时间没有失败的调用。降级通常就藏在这里——没有失败不等于模型在干活，看上面的模型参与率。</p>
                      ) : (
                        <div className="admin-table-wrap">
                          <table className="admin-table">
                            <thead><tr><th>时间</th><th>用途</th><th>错误</th></tr></thead>
                            <tbody>
                              {aiUsage.usage.recentFailures.map((row, index) => (
                                <tr key={`${row.createdAt}-${index}`}>
                                  <td>{formatTime(row.createdAt)}<small>{row.model}{row.statusCode ? ` · HTTP ${row.statusCode}` : ''}</small></td>
                                  <td>{PURPOSE_LABELS[row.purpose] || row.purpose}</td>
                                  <td className="ai-error-cell">{row.error}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>
                  </div>

                  <section className="admin-block">
                    <div className="admin-block-head">
                      <div><span className="rail-kicker">Run history</span><h2>最近 12 轮管线</h2></div>
                      <span className="admin-block-note">降级 = 跑完了但模型没参与</span>
                    </div>
                    {aiUsage.pipeline.runs.length === 0 ? (
                      <p className="account-empty-text">还没有运行记录。</p>
                    ) : (
                      <ul className="ai-run-list">
                        {aiUsage.pipeline.runs.map((run) => {
                          const cls = run.degraded ? 'is-degraded' : run.status === 'finished' ? 'is-ok' : 'is-failed';
                          const label = run.degraded ? '降级' : run.status === 'finished' ? '正常' : '失败';
                          return (
                            <li key={run.startedAt}>
                              <time>{formatTime(run.startedAt)}</time>
                              <span className={`ai-run-tag ${cls}`}>{label}</span>
                              <span className="ai-run-steps">
                                {run.trigger || '—'} · {run.stepsOk}/{run.stepsTotal} 步成功
                                {run.degradedSteps.length > 0 ? ` · 降级环节：${run.degradedSteps.join('、')}` : ''}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </>
          )}

          {tab === 'feedback' && (
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Reader feedback</span><h2>用户反馈</h2></div>
                <span className="admin-block-note">
                  {feedbackLoading
                    ? '读取中…'
                    : `待处理 ${feedbackCounts.open} · 已处理 ${feedbackCounts.handled} · 不处理 ${feedbackCounts.ignored}`}
                </span>
              </div>

              <p className="feedback-intro">
                反馈是访客在站内直接提交的，不需要登录，所以没有署名，只有他自己愿意留的联系方式。
                「未分类 / 内容很奇怪」这类多为随手一写，处理时以采纳与否为准，不必逐条回复。
              </p>

              <div className="admin-range feedback-filter">
                {([
                  ['all', `全部 ${feedbackCounts.total}`],
                  ['open', `待处理 ${feedbackCounts.open}`],
                  ['handled', `已处理 ${feedbackCounts.handled}`],
                  ['ignored', `不处理 ${feedbackCounts.ignored}`],
                ] as Array<[FeedbackFilter, string]>).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={feedbackFilter === value ? 'active' : ''}
                    onClick={() => setFeedbackFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {feedbackMessage && <p className="auth-info">{feedbackMessage}</p>}

              {visibleFeedbacks.length === 0 ? (
                <p className="account-empty-text">
                  {feedbackCounts.total === 0
                    ? '还没有人提交反馈。站内右下角的「反馈」入口提交后会出现在这里。'
                    : '这个筛选下没有条目，换个状态看看。'}
                </p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table feedback-table">
                    <thead>
                      <tr>
                        <th>提交时间</th>
                        <th>分类</th>
                        <th>内容</th>
                        <th>来源页</th>
                        <th>状态</th>
                        <th>处理</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleFeedbacks.map((row) => {
                        const meta = describeFeedbackStatus(row.status);
                        return (
                          <tr key={row.id}>
                            <td>
                              <strong>{formatTime(row.created_at)}</strong>
                              <small>{describeWaiting(row.status, row.created_at)}</small>
                            </td>
                            <td><span className="feedback-cat">{shortCategory(row.category)}</span></td>
                            <td className="feedback-content">
                              <span>{row.content}</span>
                              {row.contact && <small>联系方式：{row.contact}</small>}
                              {row.admin_note && <small className="feedback-note">备注：{row.admin_note}</small>}
                            </td>
                            <td className="feedback-source">{pagePath(row.page_url)}</td>
                            <td>
                              <span className={`audit-tone is-${meta.tone}`}>{meta.label}</span>
                              {row.handled_at && <small>{formatTime(row.handled_at)}</small>}
                            </td>
                            <td className="feedback-actions">
                              <input
                                type="text"
                                className="feedback-note-input"
                                placeholder="备注（可选）"
                                value={noteDraft[row.id] ?? row.admin_note ?? ''}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setNoteDraft((draft) => ({ ...draft, [row.id]: value }));
                                }}
                              />
                              <div>
                                {row.status !== 'open' ? (
                                  <button
                                    type="button"
                                    className="admin-mini"
                                    disabled={feedbackBusy === row.id}
                                    onClick={() => void markFeedback(row, 'open')}
                                  >
                                    重新打开
                                  </button>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="admin-mini"
                                      disabled={feedbackBusy === row.id}
                                      onClick={() => void markFeedback(row, 'handled')}
                                    >
                                      已处理
                                    </button>
                                    <button
                                      type="button"
                                      className="admin-mini is-danger"
                                      disabled={feedbackBusy === row.id}
                                      onClick={() => void markFeedback(row, 'ignored')}
                                    >
                                      不处理
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="admin-permission-note">
                <h3>这条链路谁能看</h3>
                <p>
                  反馈表没有对客户端开放任何读取策略：游客能提交，但谁都读不回来（包括提交者自己）。
                  后台通过 admin_feedbacks() 读取，函数体内用 is_admin() 把门，非管理员拿到的是 forbidden。
                </p>
                <p>
                  每次改状态都会写一条审计（admin_set_feedback_status），记下改前、改后和备注。
                  备注可以为空；填了就会一直显示在内容下方，下次再改状态时输入框里带出原备注。
                </p>
              </div>
            </section>
          )}

          {tab === 'models' && (
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">AI providers</span><h2>AI 接入</h2></div>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <span className="admin-block-note">
                    {modelsLoading ? '读取中…' : `${aiModels.filter((row) => row.is_active).length} 个启用`}
                  </span>
                  <button type="button" className="admin-mini" onClick={openAddModel} disabled={modelBusy === 'create'}>
                    <Plus size={13} /> 添加模型
                  </button>
                </div>
              </div>

              <p className="feedback-intro">
                这里接的是「OpenAI 兼容协议」的云端模型：填供应商、API Key 和模型名，测试连通后保存。
                密钥只加密存放在云库、只有管理员能读，页面上永远只显示后 4 位；
                评分与预筛会优先用「默认」这个模型，没有默认时回落到环境变量里的配置。
              </p>

              {modelsMessage && <p className="auth-info">{modelsMessage}</p>}
              {modelTest && (
                <p className={modelTest.ok ? 'auth-info' : 'auth-error'}>{modelTest.text}</p>
              )}

              {aiModels.length === 0 ? (
                <p className="account-empty-text">
                  还没有接入模型。点右上角「添加模型」，填入 DeepSeek / OpenAI 等兼容接口的 API Key 即可。
                </p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>别名</th><th>供应商</th><th>模型</th><th>密钥</th>
                        <th>状态</th><th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {aiModels.map((row) => (
                        <tr key={row.id}>
                          <td>
                            <strong>{row.label}</strong>
                            {row.is_default && <small>默认模型</small>}
                            {row.note && <small>{row.note}</small>}
                          </td>
                          <td>{providerLabel(row.provider)}<small>{row.base_url}</small></td>
                          <td><code className="key-mask">{row.model}</code></td>
                          <td><code className="key-mask">{maskSecret(row.api_key_hint)}</code></td>
                          <td>
                            <span className={`audit-tone is-${row.is_active ? 'ok' : 'muted'}`}>
                              {row.is_active ? '启用' : '停用'}
                            </span>
                          </td>
                          <td>
                            <div className="model-actions">
                              <button
                                type="button"
                                className="admin-mini"
                                disabled={modelBusy === `test:${row.id}`}
                                onClick={() => void testSavedModel(row)}
                              >
                                {modelBusy === `test:${row.id}` ? '测试中…' : '测试'}
                              </button>
                              <button
                                type="button"
                                className="admin-mini"
                                disabled={modelBusy === `toggle:${row.id}`}
                                onClick={() => void toggleModelFlag(row, { is_active: !row.is_active })}
                              >
                                {row.is_active ? '停用' : '启用'}
                              </button>
                              {!row.is_default && (
                                <button
                                  type="button"
                                  className="admin-mini"
                                  disabled={modelBusy === `toggle:${row.id}`}
                                  onClick={() => void toggleModelFlag(row, { is_default: true, is_active: true })}
                                >
                                  设为默认
                                </button>
                              )}
                              <button
                                type="button"
                                className="admin-mini is-danger"
                                disabled={modelBusy === `delete:${row.id}`}
                                onClick={() => void removeModelRow(row)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="admin-permission-note">
                <h3>接入说明</h3>
                <p>供应商只支持 OpenAI 兼容协议：所有请求都走 <code>POST {'{base_url}'}/chat/completions</code>，用 <code>Authorization: Bearer &lt;API Key&gt;</code> 鉴权。</p>
                <p>测试会真发一个 8 token 的小请求，会扣一点点额度，但能一次把「密钥错 / 地址错 / 模型名错」三类问题分开。</p>
                <p>密钥入库后不可再查看明文，只显示后 4 位；要换密钥就删掉这个模型重新添加。</p>
              </div>
            </section>
          )}

          {addModelOpen && (
            <div className="auth-modal" role="dialog" aria-modal="true" aria-label="添加模型">
              <button type="button" className="auth-backdrop" aria-label="关闭" onClick={() => setAddModelOpen(false)} />
              <div className="auth-card" style={{ width: 'min(520px, 100%)' }}>
                <div className="auth-head">
                  <div>
                    <p className="auth-kicker">Add model</p>
                    <h2>添加模型</h2>
                  </div>
                  <button type="button" className="auth-close" onClick={() => setAddModelOpen(false)} aria-label="关闭">
                    <X size={16} />
                  </button>
                </div>

                <p className="auth-sub">供应商（仅支持 OpenAI 兼容协议 API）</p>

                <label className="auth-field">
                  <span>供应商</span>
                  <select
                    value={modelForm.provider}
                    onChange={(event) => {
                      const next = event.target.value;
                      const preset = providerPreset(next);
                      setModelForm({
                        ...modelForm,
                        provider: next,
                        baseUrl: preset?.baseUrl || '',
                        model: preset?.models[0] || '',
                      });
                      setModelTest(null);
                    }}
                  >
                    {AI_PROVIDERS.map((item) => (
                      <option key={item.id} value={item.id}>{item.label}</option>
                    ))}
                  </select>
                </label>

                <label className="auth-field">
                  <span>接口地址（base_url）</span>
                  <input
                    type="text"
                    value={modelForm.baseUrl}
                    placeholder="https://api.deepseek.com/v1"
                    onChange={(event) => { setModelForm({ ...modelForm, baseUrl: event.target.value }); setModelTest(null); }}
                  />
                </label>

                <div className="auth-code-row">
                  <label className="auth-field">
                    <span>API Key</span>
                    <input
                      type="password"
                      value={modelForm.apiKey}
                      placeholder="输入你的 API Key"
                      autoComplete="off"
                      onChange={(event) => { setModelForm({ ...modelForm, apiKey: event.target.value }); setModelTest(null); }}
                    />
                  </label>
                  <button
                    type="button"
                    className="auth-code-btn"
                    disabled={modelBusy === 'test'}
                    onClick={() => void runModelTest(modelForm)}
                  >
                    {modelBusy === 'test' ? '测试中…' : '测试连接'}
                  </button>
                </div>

                <label className="auth-field">
                  <span>模型名称</span>
                  <input
                    type="text"
                    list="ai-model-options"
                    value={modelForm.model}
                    placeholder="deepseek-chat"
                    onChange={(event) => { setModelForm({ ...modelForm, model: event.target.value }); setModelTest(null); }}
                  />
                  <datalist id="ai-model-options">
                    {(providerPreset(modelForm.provider)?.models || []).map((name) => (
                      <option key={name} value={name} />
                    ))}
                  </datalist>
                </label>

                <label className="auth-field">
                  <span>别名（列表里显示的名字）</span>
                  <input
                    type="text"
                    value={modelForm.label}
                    placeholder="例如：DeepSeek 主力"
                    onChange={(event) => setModelForm({ ...modelForm, label: event.target.value })}
                  />
                </label>

                <label className="auth-field">
                  <span>备注（可选）</span>
                  <input
                    type="text"
                    value={modelForm.note}
                    placeholder="用途、负责人等"
                    onChange={(event) => setModelForm({ ...modelForm, note: event.target.value })}
                  />
                </label>

                {modelTest && (
                  <p className={modelTest.ok ? 'auth-info' : 'auth-error'}>{modelTest.text}</p>
                )}
                {modelsMessage && <p className="auth-error">{modelsMessage}</p>}

                <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                  <button
                    type="button"
                    className="auth-submit"
                    disabled={modelBusy === 'create'}
                    onClick={() => void addModel()}
                  >
                    {modelBusy === 'create' ? '保存中…' : '添加并保存'}
                  </button>
                  <button
                    type="button"
                    className="auth-workbuddy"
                    style={{ width: 110 }}
                    onClick={() => setAddModelOpen(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}

          {tab === 'audit' && (() => {
            const q = auditQuery.trim().toLowerCase();
            const shown = audit.filter((row) => {
              if (auditFilter !== 'all' && auditGroup(row.action) !== auditFilter) return false;
              if (!q) return true;
              const hay = [row.actor_name, row.target_name, row.action, row.actor_id, row.target_id]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
              return hay.includes(q);
            });
            return (
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Audit trail</span><h2>登录与后台操作</h2></div>
                <span className="admin-block-note">
                  最近 {audit.length} 条 · 当前显示 {shown.length} 条 · 只读
                </span>
              </div>

              <div className="audit-filter">
                <div className="audit-filter-tabs">
                  <button
                    type="button"
                    className={auditFilter === 'all' ? 'active' : ''}
                    onClick={() => setAuditFilter('all')}
                  >
                    全部 <span>{audit.length}</span>
                  </button>
                  {(Object.keys(AUDIT_GROUP_LABELS) as AuditGroup[]).map((group) => {
                    const count = audit.filter((row) => auditGroup(row.action) === group).length;
                    return (
                      <button
                        key={group}
                        type="button"
                        className={auditFilter === group ? 'active' : ''}
                        onClick={() => setAuditFilter(group)}
                      >
                        {AUDIT_GROUP_LABELS[group]} <span>{count}</span>
                      </button>
                    );
                  })}
                </div>
                <input
                  type="search"
                  value={auditQuery}
                  onChange={(event) => setAuditQuery(event.target.value)}
                  placeholder="按操作人 / 对象筛选"
                  aria-label="按操作人或对象筛选审计记录"
                />
              </div>

              {audit.length === 0 ? (
                <p className="account-empty-text">
                  还没有审计记录。用户下次登录、或你调整角色 / 启停账号时，这里会出现对应条目。
                </p>
              ) : shown.length === 0 ? (
                <p className="account-empty-text">当前筛选条件下没有记录。</p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead><tr><th>时间</th><th>动作</th><th>操作人</th><th>对象</th><th>说明</th></tr></thead>
                    <tbody>
                      {shown.map((row) => {
                        const meta = describeAuditAction(row.action);
                        const detail = [describeAuditDetail(row.action, row.detail), meta.hint].filter(Boolean).join(' · ');
                        const actorRole = row.actor_role === 'admin'
                          ? '管理员'
                          : row.actor_role === 'member'
                            ? '普通用户'
                            : row.actor_id
                              ? `已注销 ${row.actor_id.slice(0, 6)}…`
                              : '匿名';
                        return (
                          <tr key={row.id}>
                            <td>{formatTime(row.created_at)}</td>
                            <td><span className={`audit-tone is-${meta.tone}`}>{meta.label}</span></td>
                            <td>
                              <strong>{row.actor_name || '—'}</strong>
                              <small>{actorRole}</small>
                            </td>
                            <td>{describeAuditTarget(row.target_name, row.target_id, row.action)}</td>
                            <td className="audit-detail">{detail}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="admin-permission-note">
                <h3>这份记录谁能看、能改吗</h3>
                <p>
                  审计表对客户端完全关闭：RLS 开着但没有任何策略，写入只发生在数据库函数内部。
                  管理员通过 admin_audit_logs() 读取，只能读，没有改和删的通道——日志能被编辑就不叫审计了。
                </p>
                <p>
                  「登录」记真实登录（每次登录一条），「活跃访问」按 8 小时去重，避免每刷新一次页面就记一条；
                  被停用账号的每次尝试会单独记为「停用期间尝试登录」，那是判断有人在硬试的信号。
                </p>
              </div>
            </section>
            );
          })()}
        </>
      )}
    </AppShell>
  );
}
