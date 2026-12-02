'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import AppShell from '@/components/AppShell';
import LoginPanel from '@/components/auth/LoginPanel';
import { useAuth } from '@/components/auth/AuthProvider';

export default function LoginPage() {
  const { session, profile, loading, isAdmin, refreshProfile } = useAuth();
  const [adminMode, setAdminMode] = useState(false);

  useEffect(() => {
    setAdminMode(new URLSearchParams(window.location.search).get('mode') === 'admin');
  }, []);

  return (
    <AppShell>
      <header className="page-intro">
        <p className="page-eyebrow">{adminMode ? 'Administrator access' : 'Account access'}</p>
        <h1 className="page-title">{adminMode ? '管理员登录' : '用户登录'}</h1>
        <p className="page-description">
          {adminMode
            ? '管理员账号可查看访问与互动数据、管理用户角色；普通内容账号请从右上角登录。'
            : '手机号或邮箱验证码即可登录，无需设置密码。登录后可点赞、收藏与管理自己的阅读记录。'}
        </p>
      </header>

      <div className="login-page-grid">
        {loading ? (
          <p className="auth-loading">正在检查登录状态…</p>
        ) : session ? (
          <div className="auth-card login-state-card">
            <p className="auth-kicker">Signed in</p>
            <h2>{profile?.display_name || session.user.name || '已登录'}</h2>
            <p className="auth-sub">
              {isAdmin ? '当前账号拥有管理员权限。' : '当前账号为普通用户，可点赞、收藏与查看阅读记录。'}
            </p>
            <div className="login-state-actions">
              {isAdmin && <Link href="/admin" className="auth-submit">进入管理后台</Link>}
              <Link href="/account" className="auth-workbuddy">我的主页</Link>
              <Link href="/" className="auth-text-link">返回首页</Link>
            </div>
          </div>
        ) : (
          <LoginPanel inline onSignedIn={async () => { await refreshProfile(); }} />
        )}

        <aside className="login-side">
          <section className="rail-card">
            <span className="rail-kicker">账号能做什么</span>
            <ul className="rail-list">
              <li>点赞与收藏，形成自己的行业资料夹</li>
              <li>保留阅读记录，随时回到看过的文章</li>
              <li>后续按区域、行业订阅日报与提醒</li>
            </ul>
          </section>
          <section className="rail-card">
            <span className="rail-kicker">权限边界</span>
            <p>普通用户只看自己的阅读与点赞记录；管理员才能看全站浏览量、热门内容和用户列表。</p>
            <p>所有管理接口在数据库侧再次校验管理员身份，前端隐藏不是唯一防线。</p>
          </section>
        </aside>
      </div>
    </AppShell>
  );
}
