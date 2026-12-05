'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cloud } from '@/lib/cloud';

type Channel = 'phone' | 'email' | 'wechat';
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
  // 上游（腾讯云短信 / 邮件服务）的错误是英文长句，直接丢给用户看不懂。
  // 这里把最常见的几条翻成人话——尤其是"收不到验证码"的真实原因。
  if (/PhoneNumberDailyLimit/i.test(message)) {
    return '该手机号今天收到的验证码已达上限（服务商限制），请明天再试，或改用邮箱、微信扫码登录。';
  }
  if (/LimitExceeded/i.test(message)) {
    return '发送太频繁，已被服务商限流。请过一会儿再试，或改用其他登录方式。';
  }
  if (/InvalidParameter|invalid phone|phone_number/i.test(message)) {
    return '这个手机号服务商不接收（可能是号段不支持），请换成常用手机号或改用邮箱登录。';
  }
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

  // —— 微信扫码登录 ——
  // 页内二维码用 iframe 嵌微信官方的 qrconnect 页面（它没有设 X-Frame-Options，
  // 可以嵌）。扫码确认后，电脑上的这个 iframe 会被微信自己跳到回调，
  // 最终落到本站 /login/wechat，那里换完会话再 postMessage 通知这里。
  const [wechatUrl, setWechatUrl] = useState('');
  const [wechatLoading, setWechatLoading] = useState(false);
  const [wechatError, setWechatError] = useState('');
  const [wechatFrameKey, setWechatFrameKey] = useState(0);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown((value) => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown]);

  useEffect(() => {
    if (!open && !inline) return;
    // 支持 /login?tab=wechat 直达扫码，省一次点击
    if (new URLSearchParams(window.location.search).get('tab') === 'wechat') {
      switchTab('wechat');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, inline]);

  useEffect(() => {
    if (!open && !inline) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose?.();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, inline, onClose]);

  // 弹窗打开时锁住背景滚动。不锁的话滚轮会滚到底下的文章，
  // 关掉弹窗时阅读位置已经跑掉了。inline 是页面内嵌表单，不该锁。
  useEffect(() => {
    if (inline || !open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [inline, open]);

  async function loadWechatQr() {
    // 平台的授权中转只接受已注册的 https 域名，回调地址写成 localhost 会直接 400。
    // 所以本地预览时不报"二维码生成失败"这种误导信息，直接说清楚原因。
    if (window.location.protocol !== 'https:') {
      setWechatError('微信扫码登录需要在正式站点（https）使用；本地预览请改用手机号或邮箱。');
      return;
    }
    setWechatLoading(true);
    setWechatError('');
    try {
      const started = await cloud.auth.signInWithOAuth({
        provider: 'wechat',
        redirectTo: `${window.location.origin}/login/wechat`,
      });
      if (started.error || !started.data) {
        setWechatError(authErrorMessage(started.error));
        return;
      }
      setWechatUrl(started.data.url);
      setWechatFrameKey((value) => value + 1);
    } catch (err) {
      setWechatError(err instanceof Error ? err.message : '二维码生成失败，请改用手机号或邮箱登录。');
    } finally {
      setWechatLoading(false);
    }
  }

  const finishIfSignedIn = useCallback(async () => {
    const { data } = await cloud.auth.getSession();
    if (!data) return false;
    await onSignedIn(data);
    setInfo('微信登录成功');
    onClose?.();
    return true;
  }, [onSignedIn, onClose]);

  // 扫码是在手机上确认的，电脑这边的 iframe 只能靠 postMessage（同源）或轮询
  // 本地会话感知结果。两条路都留着：postMessage 即时，轮询兜住被拦的情况。
  useEffect(() => {
    if (tab !== 'wechat') return;
    let stopped = false;

    function onMessage(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as { type?: string } | null;
      if (!payload || payload.type !== 'factoring-hot:wechat-login') return;
      if (!stopped) void finishIfSignedIn();
    }

    window.addEventListener('message', onMessage);
    const timer = window.setInterval(() => {
      if (!stopped) void finishIfSignedIn();
    }, 4000);

    return () => {
      stopped = true;
      window.removeEventListener('message', onMessage);
      window.clearInterval(timer);
    };
  }, [tab, finishIfSignedIn]);

  function switchTab(next: Channel) {
    setTab(next);
    setCode('');
    setChallenge(null);
    setError('');
    setInfo('');
    if (next === 'wechat' && !wechatUrl && !wechatLoading) void loadWechatQr();
  }

  async function sendCode() {
    if (tab === 'wechat') return;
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
    if (tab === 'wechat') return;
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

  // Hook 必须全部在早返回之前，所以这条判断放在这里而不是组件顶部。
  if (!open && !inline) return null;

  const content = (
    <div className="auth-card">
      <div className="auth-head">
        <div>
          <p className="auth-kicker">Account · 供应链金融 HOT</p>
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
          aria-selected={tab === 'wechat'}
          className={tab === 'wechat' ? 'active' : ''}
          onClick={() => switchTab('wechat')}
        >
          微信扫码
        </button>
      </div>

      {tab === 'wechat' ? (
        <div className="auth-wechat">
          {wechatLoading && <p className="auth-wechat-hint">正在生成二维码…</p>}
          {wechatError && <p className="auth-error">{wechatError}</p>}
          {wechatUrl && !wechatError && (
            <>
              <div className="auth-wechat-frame">
                <iframe
                  key={wechatFrameKey}
                  src={wechatUrl}
                  title="微信扫码登录"
                  width="330"
                  height="400"
                  frameBorder="0"
                  scrolling="no"
                />
              </div>
              <p className="auth-wechat-hint">用手机微信扫一扫，在手机上确认后这里会自动登录</p>
            </>
          )}
          <div className="auth-wechat-actions">
            <button type="button" className="auth-code-btn" onClick={loadWechatQr} disabled={wechatLoading}>
              {wechatLoading ? '生成中…' : '刷新二维码'}
            </button>
            {wechatUrl && (
              <a className="auth-text-link" href={wechatUrl} target="_blank" rel="noreferrer">
                二维码打不开？在新窗口打开
              </a>
            )}
          </div>
        </div>
      ) : (
        <>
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

          <button type="button" className="auth-submit" onClick={submitCode} disabled={submitting}>
            {submitting ? '登录中…' : '登录 / 注册'}
          </button>
        </>
      )}

      {info && <p className="auth-info">{info}</p>}
      {error && <p className="auth-error">{error}</p>}

      <p className="auth-tip">
        {tab === 'phone'
          ? '同一手机号每天短信条数有上限；收不到可换邮箱或微信扫码。'
          : tab === 'email'
            ? '邮件可能进垃圾箱；一分钟内没收到，可用微信扫码登录。'
            : '二维码 5 分钟内有效，过期点「刷新二维码」。'}
      </p>

      <div className="auth-divider"><span>或</span></div>
      <button type="button" className="auth-workbuddy" onClick={signInWithWorkBuddy} disabled={oauthLoading}>
        {oauthLoading ? '跳转中…' : '使用 WorkBuddy 账号登录'}
      </button>

      <p className="auth-note">
        未注册的手机号或邮箱验证后将自动创建账号，但新账号是<strong>待激活</strong>状态，
        需要站点负责人给的邀请码才能在「我的主页」里激活。登录即表示同意本站内容仅用于行业研究，引用请以原文为准。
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
