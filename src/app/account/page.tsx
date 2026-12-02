'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowUpRight, Clock3, Heart, ShieldCheck, UserRound } from 'lucide-react';
import AppShell from '@/components/AppShell';
import { useAuth } from '@/components/auth/AuthProvider';
import { fetchMyLikes, fetchMyViews, updateMyProfile } from '@/lib/account';
import type { ArticleLikeRow, ArticleViewRow } from '@/lib/cloud';

type Tab = 'profile' | 'likes' | 'history';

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
  const { session, profile, loading, isAdmin, openLogin, refreshProfile } = useAuth();
  const [tab, setTab] = useState<Tab>('profile');
  const [name, setName] = useState('');
  const [org, setOrg] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [likes, setLikes] = useState<ArticleLikeRow[]>([]);
  const [views, setViews] = useState<ArticleViewRow[]>([]);

  useEffect(() => {
    if (!profile) return;
    setName(profile.display_name || '');
    setOrg(profile.org || '');
  }, [profile]);

  useEffect(() => {
    if (!session) return;
    void fetchMyLikes(session.user.id, 30).then(setLikes);
    void fetchMyViews(session.user.id, 40).then(setViews);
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
              <span className={`account-badge ${isAdmin ? 'is-admin' : ''}`}>
                {isAdmin ? '管理员' : '普通用户'}
              </span>
            </div>
          </section>

          <div className="account-tabs" role="tablist">
            <button type="button" className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>个人资料</button>
            <button type="button" className={tab === 'likes' ? 'active' : ''} onClick={() => setTab('likes')}>我的点赞 <span>{likes.length}</span></button>
            <button type="button" className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>阅读记录 <span>{views.length}</span></button>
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
              <p className="account-hint">登录方式：{profile?.phone ? '手机号' : profile?.email ? '邮箱' : 'WorkBuddy'}</p>
              <button type="button" className="auth-submit" onClick={saveProfile} disabled={saving}>
                {saving ? '保存中…' : '保存资料'}
              </button>
              {message && <p className="auth-info">{message}</p>}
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
        </>
      )}
    </AppShell>
  );
}
