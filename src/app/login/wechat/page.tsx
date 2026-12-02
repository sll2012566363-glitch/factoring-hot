'use client';

import { useEffect, useState } from 'react';
import { cloud } from '@/lib/cloud';

/**
 * 微信网页扫码的落地页。
 *
 * 这个页面有两个身份：
 * 1. 被登录面板以 iframe 嵌进来时——扫码确认后，微信把浏览器跳到平台回调，
 *    平台再 302 到这里；在这里用 code 换会话，然后 postMessage 通知父窗口。
 *    iframe 与父窗口同源，localStorage 里那份会话是共享的，父窗口直接就能读到。
 * 2. 用户点了「在新窗口打开」时——独立页面，换完会话直接回首页。
 *
 * 为什么不把落地页做成 /login：/login 带完整 AppShell，在 340px 的 iframe 里
 * 会把版面撑烂，而且它的 AuthProvider 启动逻辑和这里要做的兑换会打架。
 */

const MESSAGE_TYPE = 'factoring-hot:wechat-login';

export default function WechatCallbackPage() {
  const [state, setState] = useState<'working' | 'ok' | 'fail'>('working');
  const [detail, setDetail] = useState('');
  const inIframe = typeof window !== 'undefined' && window.parent !== window;

  useEffect(() => {
    let cancelled = false;

    async function run() {
      const search = window.location.search;
      if (!search.includes('code=')) {
        setState('fail');
        setDetail('没有拿到微信授权码，可能是在授权页点了取消。');
        return;
      }
      try {
        const result = await cloud.auth.handleWechatWebCallback(search);
        if (cancelled) return;
        if (result.error || !result.data) {
          setState('fail');
          setDetail(result.error?.message || '微信授权码兑换失败，请重新扫码。');
          return;
        }
        setState('ok');
        // 同源 iframe：告诉父窗口"人登录好了"，让它去读会话并收起登录框
        if (window.parent !== window) {
          window.parent.postMessage({ type: MESSAGE_TYPE, ok: true }, window.location.origin);
        } else {
          window.location.replace('/');
        }
      } catch (error) {
        if (cancelled) return;
        setState('fail');
        setDetail(error instanceof Error ? error.message : '微信登录失败');
      }
    }

    run();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="auth-wechat-result">
      {state === 'working' && <p>正在完成微信登录…</p>}
      {state === 'ok' && <p>{inIframe ? '登录成功，正在返回…' : '登录成功，正在跳转…'}</p>}
      {state === 'fail' && (
        <>
          <p className="auth-wechat-fail">微信登录未完成</p>
          <p>{detail}</p>
          <a href="/login" target="_top">回到登录页</a>
        </>
      )}
    </div>
  );
}
