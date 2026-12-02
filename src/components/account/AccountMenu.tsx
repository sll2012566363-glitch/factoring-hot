'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LogIn, LogOut, ShieldCheck, UserRound } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';

function displayName(name?: string): string {
  if (!name) return '已登录';
  return name.length > 8 ? `${name.slice(0, 8)}…` : name;
}

export default function AccountMenu() {
  const { session, profile, loading, isAdmin, openLogin, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (loading) {
    return <span className="account-loading">账户…</span>;
  }

  if (!session) {
    return (
      <div className="account">
        <button type="button" className="account-login" onClick={openLogin}>
          <LogIn size={14} /> 登录
        </button>
      </div>
    );
  }

  const name = profile?.display_name || session.user.name || session.user.email || '已登录';
  const initial = name.trim().slice(0, 1).toUpperCase();

  return (
    <div className="account account--signed" ref={boxRef}>
      <button
        type="button"
        className="account-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        <span className="account-avatar">{initial}</span>
        <span className="account-name">{displayName(name)}</span>
        {isAdmin && <span className="account-role">管理员</span>}
        <ChevronDown size={13} />
      </button>

      {open && (
        <div className="account-menu" role="menu">
          <div className="account-menu-head">
            <strong>{name}</strong>
            <span>{profile?.email || profile?.phone || session.user.email || '已登录用户'}</span>
            <em>{isAdmin ? '管理员账号' : '普通用户'}</em>
          </div>
          <Link href="/account" className="account-menu-item" role="menuitem" onClick={() => setOpen(false)}>
            <UserRound size={14} /> 我的主页
          </Link>
          {isAdmin && (
            <Link href="/admin" className="account-menu-item" role="menuitem" onClick={() => setOpen(false)}>
              <ShieldCheck size={14} /> 管理后台
            </Link>
          )}
          <button
            type="button"
            className="account-menu-item account-menu-exit"
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              await signOut();
            }}
          >
            <LogOut size={14} /> 退出登录
          </button>
        </div>
      )}
    </div>
  );
}
