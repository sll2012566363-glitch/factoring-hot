'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Activity, BarChart3, Eye, Heart, RefreshCw, ShieldCheck, Users } from 'lucide-react';
import AppShell from '@/components/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  fetchAdminActivity,
  fetchAdminOverview,
  fetchAdminTopArticles,
  fetchAdminUsers,
  setUserRole,
  setUserStatus,
} from '@/lib/account';
import type { AdminActivity, AdminOverview, AdminTopArticle, AdminUser } from '@/lib/cloud';

type Tab = 'overview' | 'users' | 'content';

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
  const { session, profile, loading: authLoading, isAdmin, openLogin } = useAuth();
  const [tab, setTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [top, setTop] = useState<AdminTopArticle[]>([]);
  const [activity, setActivity] = useState<AdminActivity[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [days, setDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMessage, setActionMessage] = useState('');

  const refresh = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const [nextOverview, nextTop, nextActivity, nextUsers] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminTopArticles(days, 12),
        fetchAdminActivity(24),
        fetchAdminUsers(),
      ]);
      if (!nextOverview) setError('读取管理数据失败，请确认当前账号仍有管理员权限。');
      setOverview(nextOverview);
      setTop(nextTop);
      setActivity(nextActivity);
      setUsers(nextUsers);
    } finally {
      setLoading(false);
    }
  }, [isAdmin, days]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function changeRole(user: AdminUser, role: 'member' | 'admin') {
    setActionMessage('');
    const message = await setUserRole(user.user_id, role);
    if (message) {
      setActionMessage(message);
      return;
    }
    setActionMessage(`已将 ${user.display_name || '该用户'} 设为${role === 'admin' ? '管理员' : '普通用户'}`);
    await refresh();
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
    await refresh();
  }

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
        </div>
      ) : (
        <>
          <div className="admin-toolbar">
            <div className="admin-tabs" role="tablist">
              <button type="button" className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}>
                <BarChart3 size={14} /> 概览
              </button>
              <button type="button" className={tab === 'users' ? 'active' : ''} onClick={() => setTab('users')}>
                <Users size={14} /> 用户
              </button>
              <button type="button" className={tab === 'content' ? 'active' : ''} onClick={() => setTab('content')}>
                <Eye size={14} /> 内容表现
              </button>
            </div>
            <button type="button" className="admin-refresh" onClick={refresh} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} /> {loading ? '刷新中' : '刷新数据'}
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

          {tab === 'users' && (
            <section className="admin-block">
              <div className="admin-block-head">
                <div><span className="rail-kicker">Users</span><h2>用户与权限</h2></div>
                <span className="admin-block-note">共 {users.length} 人</span>
              </div>
              {users.length === 0 ? (
                <p className="account-empty-text">还没有用户登录过。</p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table admin-table--users">
                    <thead><tr><th>用户</th><th>联系方式</th><th>角色</th><th>状态</th><th>阅读 / 点赞</th><th>最近登录</th><th>操作</th></tr></thead>
                    <tbody>
                      {users.map((user) => (
                        <tr key={user.user_id}>
                          <td>
                            <strong>{user.display_name || '未命名用户'}</strong>
                            <small>{user.org || '未填写机构'}</small>
                          </td>
                          <td>{maskPhone(user.phone) !== '—' ? maskPhone(user.phone) : maskEmail(user.email)}</td>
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
                          <td><span className={`admin-status ${user.status === 'active' ? 'is-active' : 'is-disabled'}`}>{user.status === 'active' ? '正常' : '已停用'}</span></td>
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
              <div className="admin-permission-note">
                <h3>权限边界</h3>
                <p><strong>普通用户</strong>：浏览公开内容、点赞、查看自己的阅读记录与资料。</p>
                <p><strong>管理员</strong>：在普通用户权限之上，查看全站浏览与点赞统计、用户列表、调整角色与启停账号。</p>
                <p>所有管理员接口都在数据库函数内再次校验身份；首个登录账号自动成为管理员。</p>
              </div>
            </section>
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
        </>
      )}
    </AppShell>
  );
}
