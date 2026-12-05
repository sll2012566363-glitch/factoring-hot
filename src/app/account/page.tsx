'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Bookmark, Clock3, Download, Heart, ShieldCheck, Trash2, UserRound } from 'lucide-react';
import AppShell from '@/components/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  deleteMyAccount,
  fetchMyFavorites,
  fetchMyLikes,
  fetchMyLoginHistory,
  fetchMyViews,
  redeemInvite,
  LOGIN_METHOD_LABELS,
  updateMyProfile,
  type LoginHistoryRow,
} from '@/lib/account';
import { buildAccountExport, exportFileName } from '@/lib/account-export';
import type { ArticleFavoriteRow, ArticleLikeRow, ArticleViewRow } from '@/lib/cloud';

type Tab = 'profile' | 'favorites' | 'likes' | 'history' | 'data';

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

export default function AccountPage() {
  const { session, profile, loading, isAdmin, isPending, openLogin, refreshProfile, signOut } = useAuth();
  const [tab, setTab] = useState<Tab>('profile');
  const [name, setName] = useState('');
  const [org, setOrg] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [likes, setLikes] = useState<ArticleLikeRow[]>([]);
  const [favorites, setFavorites] = useState<ArticleFavoriteRow[]>([]);
  const [views, setViews] = useState<ArticleViewRow[]>([]);
  const [exporting, setExporting] = useState(false);
  const [dataMessage, setDataMessage] = useState('');
  const [logins, setLogins] = useState<LoginHistoryRow[]>([]);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteMessage, setInviteMessage] = useState('');
  const [inviteError, setInviteError] = useState('');

  useEffect(() => {
    if (!profile) return;
    setName(profile.display_name || '');
    setOrg(profile.org || '');
  }, [profile]);

  useEffect(() => {
    if (!session) return;
    void fetchMyLikes(session.user.id, 30).then(setLikes);
    void fetchMyFavorites(session.user.id, 40).then(setFavorites);
    void fetchMyViews(session.user.id, 40).then(setViews);
    void fetchMyLoginHistory(6).then(setLogins);
  }, [session]);

  async function saveProfile() {
    setSaving(true);
    setMessage('');
    const next = await updateMyProfile(name.trim(), org.trim());
    if (next) {
      setMessage('资料已保存');
      await refreshProfile();
    } else {
      setMessage('保存失败，请稍后再试');
    }
    setSaving(false);
  }

  /** 兑换邀请码：成功后账号从「待激活」转正，并可能带上码里指定的角色。 */
  async function applyInvite() {
    const code = inviteCode.trim();
    if (!code) {
      setInviteError('请先填入邀请码');
      return;
    }
    setInviteBusy(true);
    setInviteError('');
    setInviteMessage('');
    const result = await redeemInvite(code);
    if (!result.ok) {
      setInviteBusy(false);
      setInviteError(result.message);
      return;
    }
    await refreshProfile();
    setInviteBusy(false);
    setInviteCode('');
    setInviteMessage(
      result.profile.role === 'admin'
        ? '邀请码已生效，当前账号现在是管理员。'
        : '邀请码已生效，账号已激活，可以点赞、收藏了。'
    );
  }

  /** 导出走浏览器本地生成，不经过服务端：数据本来就在你手里，没必要再上传一次。 */
  async function downloadMyData() {
    if (!session) return;
    setExporting(true);
    setDataMessage('');
    try {
      const [allLikes, allViews, allFavorites] = await Promise.all([
        fetchMyLikes(session.user.id, 1000),
        fetchMyViews(session.user.id, 1000),
        fetchMyFavorites(session.user.id, 1000),
      ]);
      const payload = buildAccountExport(profile, allLikes, allViews, allFavorites);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exportFileName();
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setDataMessage(
        `已导出：账号资料、${payload.counts.favorites} 条收藏、${payload.counts.likes} 条点赞、${payload.counts.views} 条阅读记录。`
      );
    } catch {
      setDataMessage('导出失败，请稍后再试。');
    }
    setExporting(false);
  }

  async function confirmDelete() {
    if (deleteConfirm.trim() !== '注销') return;
    setDeleting(true);
    setDataMessage('');
    const error = await deleteMyAccount();
    setDeleting(false);
    if (error) {
      setDataMessage(error);
      return;
    }
    await signOut();
    setDeleteConfirm('');
    setTab('profile');
  }

  const rail = (
    <>
      <section className="rail-card">
        <span className="rail-kicker"><UserRound size={13} /> 账号权限</span>
        <p>{isAdmin ? '管理员：可查看全站浏览与点赞数据、管理用户角色。' : '普通用户：可点赞、收藏文章，查看自己的阅读记录。'}</p>
        {isAdmin && <Link href="/admin" className="rail-link">进入管理后台 <ArrowUpRight size={14} /></Link>}
      </section>
      <section className="rail-card">
        <span className="rail-kicker"><ShieldCheck size={13} /> 数据边界</span>
        <p>你的阅读记录和点赞只对本人与管理员可见，不会公开展示。</p>
      </section>
    </>
  );

  return (
    <AppShell rail={rail}>
      <header className="page-intro">
        <p className="page-eyebrow">My account</p>
        <h1 className="page-title">我的主页</h1>
        <p className="page-description">管理个人资料，回看点赞与阅读记录。</p>
      </header>

      {loading ? (
        <p className="auth-loading">正在加载账号…</p>
      ) : !session ? (
        <div className="account-empty">
          <h2>登录后查看个人主页</h2>
          <p>手机号或邮箱验证码即可登录，无需密码。</p>
          <button type="button" className="auth-submit" onClick={openLogin}>立即登录</button>
        </div>
      ) : (
        <>
          <section className="account-summary">
            <div className="account-summary-avatar">
              {(profile?.display_name || session.user.name || '用').slice(0, 1)}
            </div>
            <div>
              <h2>{profile?.display_name || session.user.name || '已登录用户'}</h2>
              <p>{profile?.email || profile?.phone || session.user.email || '未绑定邮箱/手机号'}</p>
              <span className={`account-badge ${isAdmin ? 'is-admin' : isPending ? 'is-pending' : ''}`}>
                {isAdmin ? '管理员' : isPending ? '待激活' : '普通用户'}
              </span>
            </div>
          </section>

          <section className={`account-invite ${isPending ? 'is-pending' : ''}`}>
            <h3>{isPending ? '账号还没有激活' : '有新的邀请码？'}</h3>
            <p>
              {isPending ? (
                <>
                  这个账号目前是<strong>待激活</strong>状态：公开内容都能看，但点赞、收藏、修改资料这些写入会被数据库直接拦下。
                  向站点负责人要一个邀请码，填在这里就能转正；如果对方给的是管理员邀请码，填完会直接拿到管理权限。
                </>
              ) : (
                <>已经激活的账号也能再填一次邀请码——如果对方发来的是管理员邀请码，填完角色会升上去（已经是管理员的不会被降级）。</>
              )}
            </p>
            <div className="account-invite-row">
              <input
                value={inviteCode}
                onChange={(event) => {
                  setInviteCode(event.target.value.toUpperCase());
                  setInviteError('');
                }}
                placeholder="粘贴 12 位邀请码"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="button" className="auth-submit" onClick={() => void applyInvite()} disabled={inviteBusy}>
                {inviteBusy ? '验证中…' : isPending ? '激活账号' : '使用邀请码'}
              </button>
            </div>
            {inviteMessage && <p className="auth-info">{inviteMessage}</p>}
            {inviteError && <p className="auth-error">{inviteError}</p>}
          </section>

          <div className="account-tabs" role="tablist">
            <button type="button" className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>个人资料</button>
            <button type="button" className={tab === 'favorites' ? 'active' : ''} onClick={() => setTab('favorites')}>我的收藏 <span>{favorites.length}</span></button>
            <button type="button" className={tab === 'likes' ? 'active' : ''} onClick={() => setTab('likes')}>我的点赞 <span>{likes.length}</span></button>
            <button type="button" className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>阅读记录 <span>{views.length}</span></button>
            <button type="button" className={tab === 'data' ? 'active' : ''} onClick={() => setTab('data')}>数据与账号</button>
          </div>

          {tab === 'profile' && (
            <section className="account-panel">
              <label className="auth-field">
                <span>显示名称</span>
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder="如：张三 / 某保理公司" />
              </label>
              <label className="auth-field">
                <span>机构</span>
                <input value={org} onChange={(event) => setOrg(event.target.value)} placeholder="选填，如：中移（上海）商业保理有限公司" />
              </label>
              <button type="button" className="auth-submit" onClick={saveProfile} disabled={saving}>
                {saving ? '保存中…' : '保存资料'}
              </button>
              {message && <p className="auth-info">{message}</p>}
            </section>
          )}

          {tab === 'profile' && (
            <section className="account-security">
              <h3>登录与安全</h3>
              <dl className="account-kv">
                <div>
                  <dt>账号标识</dt>
                  <dd>{profile?.phone || profile?.email || session.user.email || '微信 / WorkBuddy 账号'}</dd>
                </div>
                <div>
                  <dt>上次登录</dt>
                  <dd>
                    {profile?.last_login_at
                      ? `${formatTime(profile.last_login_at)} · ${LOGIN_METHOD_LABELS[profile.last_login_method || 'unknown'] || '未知方式'}`
                      : '本次是第一次登录'}
                  </dd>
                </div>
                <div>
                  <dt>首次使用</dt>
                  <dd>{profile?.created_at ? formatTime(profile.created_at) : '—'}</dd>
                </div>
              </dl>

              {logins.length > 0 && (
                <ul className="account-login-history">
                  {logins.map((item, index) => (
                    <li key={`${item.created_at}-${index}`}>
                      <span>{formatTime(item.created_at)}</span>
                      <span>
                        {item.action === 'login_blocked'
                          ? '登录被拒（账号已停用）'
                          : item.action === 'signup'
                            ? '注册并首次登录'
                            : LOGIN_METHOD_LABELS[item.method || 'unknown'] || '登录'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <p className="account-security-note">
                这是本站记录的登录痕迹（只对你自己可见）。换绑手机号或邮箱需要在登录服务商那边完成，
                本站不支持在此更换——本站也不保存密码。如果怀疑账号被盗用，请先退出登录，
                再联系站点负责人停用该账号。
              </p>
            </section>
          )}

          {tab === 'favorites' && (
            <section className="account-list">
              {favorites.length === 0 ? (
                <p className="account-empty-text"><Bookmark size={16} /> 还没有收藏。读到想留着的文章，点一下「收藏」，它就留在这里。</p>
              ) : favorites.map((item) => (
                <Link key={item.id} href={`/article/${item.article_id}`} className="account-row">
                  <span className="account-row-icon"><Bookmark size={14} /></span>
                  <span className="account-row-main">
                    <strong>{item.article_title}</strong>
                    <small>收藏于 {formatTime(item.created_at)}</small>
                  </span>
                  <ArrowUpRight size={15} />
                </Link>
              ))}
            </section>
          )}

          {tab === 'likes' && (
            <section className="account-list">
              {likes.length === 0 ? (
                <p className="account-empty-text"><Heart size={16} /> 还没有点赞记录，读到有价值的文章时点一下“点赞”。</p>
              ) : likes.map((item) => (
                <Link key={item.id} href={`/article/${item.article_id}`} className="account-row">
                  <span className="account-row-icon"><Heart size={14} /></span>
                  <span className="account-row-main">
                    <strong>{item.article_title}</strong>
                    <small>{formatTime(item.created_at)}</small>
                  </span>
                  <ArrowUpRight size={15} />
                </Link>
              ))}
            </section>
          )}

          {tab === 'history' && (
            <section className="account-list">
              {views.length === 0 ? (
                <p className="account-empty-text"><Clock3 size={16} /> 还没有阅读记录。</p>
              ) : views.map((item) => (
                <Link key={item.id} href={`/article/${item.article_id}`} className="account-row">
                  <span className="account-row-icon"><Clock3 size={14} /></span>
                  <span className="account-row-main">
                    <strong>{item.article_title}</strong>
                    <small>{item.source_name || '未知来源'} · {formatTime(item.created_at)}</small>
                  </span>
                  <ArrowUpRight size={15} />
                </Link>
              ))}
            </section>
          )}

          {tab === 'data' && (
            <section className="account-data">
              <h3>导出我的数据</h3>
              <p>
                下载一个 JSON 文件，内含你的账号资料、全部收藏、点赞与阅读记录。
                文件在你的浏览器里生成，不经过服务器，也不会发给任何第三方。
              </p>
              <div className="account-actions">
                <button type="button" className="auth-submit" onClick={downloadMyData} disabled={exporting}>
                  <Download size={14} /> {exporting ? '正在打包…' : '下载 JSON'}
                </button>
                <span className="account-data-note">
                  当前可见：收藏 {favorites.length} 条 · 点赞 {likes.length} 条 · 阅读 {views.length} 条（导出会取全量上限 1000 条）
                </span>
              </div>

              {dataMessage && <p className="auth-info">{dataMessage}</p>}

              <div className="account-danger">
                <h3><Trash2 size={14} /> 注销账号</h3>
                <p>注销是立即生效且不可撤销的。执行后会删除：</p>
                <ul>
                  <li>你的账号资料（名称、机构、联系方式）</li>
                  <li>你的全部点赞与收藏记录</li>
                  <li>你的全部阅读记录</li>
                </ul>
                <p>
                  站点会保留一条不含内容的注销记录用于安全审计。
                  同一个登录方式再次登录，会被当作新账号（普通用户）重新建档，但原有数据无法找回。
                </p>
                <p>
                  若你是唯一的管理员，请先把管理权限交给其他人再注销——系统会拦住这一步。
                </p>
                <input
                  type="text"
                  value={deleteConfirm}
                  onChange={(event) => setDeleteConfirm(event.target.value)}
                  placeholder="输入「注销」以确认"
                  aria-label="输入注销以确认"
                />
                <div className="account-actions">
                  <button
                    type="button"
                    className="auth-submit"
                    onClick={confirmDelete}
                    disabled={deleting || deleteConfirm.trim() !== '注销'}
                  >
                    {deleting ? '正在删除…' : '永久删除我的账号'}
                  </button>
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </AppShell>
  );
}
