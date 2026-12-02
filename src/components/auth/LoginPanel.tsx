'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { cloud } from '@/lib/cloud';

type Channel = 'phone' | 'email';
type Challenge = {
  channel: Channel;
  recipient: string;
  verificationId: string;
  isExistingUser: boolean;
};

function maskRecipient(value: string, channel: Channel): string {
  if (channel === 'phone') return value.replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2');
  const [name, domain] = value.split('@');
  if (!domain) return value;
  return `${name.slice(0, 2)}***@${domain}`;
}

function authErrorMessage(error: { kind?: string; message?: string } | null): string {
  if (!error) return '登录失败，请稍后重试。';
  if (error.kind === 'network' || error.kind === 'backend-unavailable') {
    return '网络暂时不可用，请稍后重试。';
  }
  if (error.kind === 'rate_limited') return '请求过于频繁，请稍后再试。';
  if (error.kind === 'invalid_grant' || error.kind === 'unauthenticated') {
    return '验证码不正确或已过期，请重新获取。';
  }
  const message = error.message || '';
  if (/未打开|disabled|not enabled/i.test(message)) {
    return '该登录方式暂未开放，请换一种方式或联系管理员。';
  }
  return message || '登录失败，请稍后重试。';
}

export default function LoginPanel({
  open = true,
  inline = false,
  onClose,
  onSignedIn,
}: {
  open?: boolean;
  inline?: boolean;
  onClose?: () => void;
  onSignedIn: (session: unknown) => void | Promise<void>;
}) {
  const [tab, setTab] = useState<Channel>('phone');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [oauthLoading, setOauthLoading] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!open && !inline) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, inline, onClose]);

  if (!open && !inline) return null;

  function switchTab(next: Channel) {
    setTab(next);
    setCode('');
    setChallenge(null);
    setError('');
    setInfo('');
  }

  async function sendCode() {
    setError('');
    setInfo('');
    const recipient = tab === 'phone' ? phone.trim() : email.trim();
    if (tab === 'phone' && !/^1\d{10}$/.test(recipient)) {
      setError('请输入正确的 11 位手机号');
      return;
    }
    if (tab === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
      setError('请输入正确的邮箱地址');
      return;
    }

    setSending(true);
    try {
      const sent = await cloud.auth.sendOtp(
        tab === 'phone' ? { phone: recipient } : { email: recipient }
      );
      if (sent.error) {
        setError(authErrorMessage(sent.error));
        return;
      }
      setChallenge({
        channel: tab,
        recipient,
        verificationId: sent.data.verificationId,
        isExistingUser: sent.data.isExistingUser,
      });
      setCountdown(60);
      setInfo(`验证码已发送至 ${maskRecipient(recipient, tab)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证码发送失败，请稍后重试。');
    } finally {
      setSending(false);
    }
  }

  async function submitCode() {
    setError('');
    const recipient = tab === 'phone' ? phone.trim() : email.trim();
    if (!challenge || challenge.recipient !== recipient || challenge.channel !== tab) {
      setError('请先获取当前手机号或邮箱的验证码');
      return;
    }
    if (!code.trim()) {
      setError('请输入验证码');
      return;
    }

    setSubmitting(true);
    try {
      const completed = await cloud.auth.verifyOtp({
        ...(tab === 'phone' ? { phone: recipient } : { email: recipient }),
        verificationId: challenge.verificationId,
        isExistingUser: challenge.isExistingUser,
        token: code.trim(),
      });
      if (completed.error) {
        setError(authErrorMessage(completed.error));
        return;
      }
      await onSignedIn(completed.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录失败，请稍后重试。');
    } finally {
      setSubmitting(false);
    }
  }

  async function signInWithWorkBuddy() {
    setError('');
    setOauthLoading(true);
    try {
      const back = new URL(window.location.href);
      back.pathname = '/';
      for (const key of ['code', 'state', 'provider', 'error']) back.searchParams.delete(key);
      const started = await cloud.auth.signInWithOAuth({
        provider: 'workbuddy',
        redirectTo: back.toString(),
      });
      if (started.error) {
        setError(authErrorMessage(started.error));
        return;
      }
      // 必须同标签页跳转：PKCE 证明存在当前标签页的 sessionStorage 里。
      window.location.assign(started.data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : '暂时无法发起 WorkBuddy 登录。');
    } finally {
      setOauthLoading(false);
    }
  }

  const content = (
    <div className="auth-card">
      <div className="auth-head">
        <div>
          <p className="auth-kicker">Account · 保理热榜</p>
          <h2>登录后继续</h2>
        </div>
        {!inline && (
          <button type="button" className="auth-close" onClick={onClose} aria-label="关闭登录">
            ×
          </button>
        )}
      </div>
      <p className="auth-sub">登录后可点赞、收藏、查看阅读记录；管理员可进入数据后台。</p>

      <div className="auth-tabs" role="tablist" aria-label="登录方式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'phone'}
          className={tab === 'phone' ? 'active' : ''}
          onClick={() => switchTab('phone')}
        >
          手机号
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'email'}
          className={tab === 'email' ? 'active' : ''}
          onClick={() => switchTab('email')}
        >
          邮箱
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={false}
          onClick={signInWithWorkBuddy}
          disabled={oauthLoading}
        >
          {oauthLoading ? '跳转中…' : 'WorkBuddy'}
        </button>
      </div>

      {tab === 'phone' ? (
        <label className="auth-field">
          <span>手机号</span>
          <input
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value);
              setError('');
            }}
            inputMode="numeric"
            autoComplete="tel"
            placeholder="请输入 11 位手机号"
          />
        </label>
      ) : (
        <label className="auth-field">
          <span>邮箱</span>
          <input
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setError('');
            }}
            type="email"
            autoComplete="email"
            placeholder="name@company.com"
          />
        </label>
      )}

      <div className="auth-code-row">
        <label className="auth-field">
          <span>验证码</span>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6 位验证码"
            onKeyDown={(event) => {
              if (event.key === 'Enter') submitCode();
            }}
          />
        </label>
        <button
          type="button"
          className="auth-code-btn"
          onClick={sendCode}
          disabled={sending || countdown > 0}
        >
          {sending ? '发送中…' : countdown > 0 ? `${countdown}s 后重发` : '获取验证码'}
        </button>
      </div>

      {info && <p className="auth-info">{info}</p>}
      {error && <p className="auth-error">{error}</p>}

      <button type="button" className="auth-submit" onClick={submitCode} disabled={submitting}>
        {submitting ? '登录中…' : '登录 / 注册'}
      </button>

      <div className="auth-divider"><span>或</span></div>
      <button type="button" className="auth-workbuddy" onClick={signInWithWorkBuddy} disabled={oauthLoading}>
        使用 WorkBuddy 账号登录
      </button>

      <p className="auth-note">
        未注册的手机号或邮箱验证后将自动创建账号。登录即表示同意本站内容仅用于行业研究，引用请以原文为准。
      </p>
      <p className="auth-admin-link">
        管理员请从 <Link href="/login?mode=admin" onClick={onClose}>管理员入口</Link> 登录
      </p>
    </div>
  );

  if (inline) return content;

  return (
    <div className="auth-modal" role="dialog" aria-modal="true" aria-label="登录">
      <button type="button" className="auth-backdrop" onClick={onClose} aria-label="关闭登录" />
      {content}
    </div>
  );
}
