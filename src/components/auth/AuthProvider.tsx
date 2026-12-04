'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { cloud, type Profile } from '@/lib/cloud';
import { ensureProfile, loadMyProfile } from '@/lib/account';
import LoginPanel from '@/components/auth/LoginPanel';

type SessionLike = {
  user: {
    id: string;
    name?: string;
    email?: string;
    phone?: string;
  };
  /**
   * 云库 access token。SDK 的 CloudSession 自带这个字段，登录态就存在 localStorage 里；
   * 后台聚合接口要在服务端用它向云库确认身份，所以这里必须往上传，而不是只留 user.id。
   */
  accessToken?: string;
};

type AuthContextValue = {
  session: SessionLike | null;
  accessToken: string | null;
  profile: Profile | null;
  loading: boolean;
  isAdmin: boolean;
  /** 账号被停用时非空：已强制登出，页面顶部据此提示原因。 */
  blockedMessage: string;
  clearBlocked: () => void;
  loginOpen: boolean;
  openLogin: () => void;
  closeLogin: () => void;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function cleanCallbackUrl() {
  const url = new URL(window.location.href);
  for (const key of ['code', 'state', 'provider', 'error']) url.searchParams.delete(key);
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionLike | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loginOpen, setLoginOpen] = useState(false);
  const [blockedMessage, setBlockedMessage] = useState('');

  const applySession = useCallback(async (nextSession: SessionLike | null) => {
    setSession(nextSession);
    if (!nextSession) {
      setProfile(null);
      setLoading(false);
      return;
    }
    const ensured = await ensureProfile(nextSession);
    const resolved = ensured ?? (await loadMyProfile(nextSession.user.id));

    // 账号被停用：登录态本身是云库签发的，前端拦不住「签发」，
    // 但可以把人立刻踢出去并说明原因。真正的门是库里的 RLS（写入策略要求 status='active'）。
    if (resolved && resolved.status !== 'active') {
      try {
        await cloud.auth.signOut();
      } catch {
        // 断网也必须能登出，本地状态照清
      }
      setSession(null);
      setProfile(null);
      setLoading(false);
      setBlockedMessage('这个账号已被停用，无法继续使用。如需恢复，请联系站点负责人。');
      return;
    }

    setBlockedMessage('');
    setProfile(resolved);
    setLoading(false);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      const url = new URL(window.location.href);
      const hasCallback = url.searchParams.has('code') || url.searchParams.has('error');

      if (hasCallback) {
        const provider = url.searchParams.get('provider');
        if (provider === 'workbuddy') {
          try {
            const result = await cloud.auth.handleWorkBuddyCallback();
            if (result.error) {
              console.error('WorkBuddy 登录回调失败:', result.error);
            } else if (result.data) {
              cleanCallbackUrl();
              if (!cancelled) await applySession(result.data as SessionLike);
              return;
            }
          } catch (error) {
            console.error('WorkBuddy 登录回调异常:', error);
          }
        }
      }

      try {
        const { data } = await cloud.auth.getSession();
        if (!cancelled) await applySession((data as SessionLike | null) ?? null);
      } catch {
        if (!cancelled) setLoading(false);
      }
    }

    boot();

    const unsubscribe = cloud.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'INITIAL_SESSION') return;
      if (event === 'TOKEN_REFRESHED') {
        // 只换票，不重跑 ensureProfile：续期是分钟级事件，每次都回写一次档案
        // 既浪费、又会把 last_seen_at 刷成噪音。
        //
        // 但**必须**把新 token 放进 state。踩过的坑：这里原先是
        // `if (event === 'TOKEN_REFRESHED') return;`，于是 React 里一直留着
        // 第一次登录时那串快照——而云库会话每次续期都会轮换、让旧 token
        // 立即失效。结果就是页面看着还登录着（profile 是缓存的），后台接口
        // 却齐刷刷回「登录状态已失效」。浏览器里其它云库调用不受影响，
        // 因为它们走 getAccessToken() 现取，这也正是当初难查的原因。
        setSession((nextSession as SessionLike | null) ?? null);
        return;
      }
      if (event === 'SIGNED_OUT') {
        setSession(null);
        setProfile(null);
        setLoading(false);
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        void applySession((nextSession as SessionLike | null) ?? null);
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applySession]);

  const refreshProfile = useCallback(async () => {
    const { data } = await cloud.auth.getSession();
    if (data) await applySession(data as SessionLike);
  }, [applySession]);

  const signOut = useCallback(async () => {
    try {
      await cloud.auth.signOut();
    } finally {
      setSession(null);
      setProfile(null);
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      accessToken: session?.accessToken ?? null,
      profile,
      loading,
      isAdmin: profile?.role === 'admin' && profile.status === 'active',
      blockedMessage,
      clearBlocked: () => setBlockedMessage(''),
      loginOpen,
      openLogin: () => setLoginOpen(true),
      closeLogin: () => setLoginOpen(false),
      refreshProfile,
      signOut,
    }),
    [session, profile, loading, blockedMessage, loginOpen, refreshProfile, signOut]
  );

  return (
    <AuthContext.Provider value={value}>
      {blockedMessage && (
        <div className="auth-blocked" role="alert">
          <span>{blockedMessage}</span>
          <button type="button" onClick={() => setBlockedMessage('')}>知道了</button>
        </div>
      )}
      {children}
      <LoginPanel
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSignedIn={async (next) => {
          await applySession(next as SessionLike);
          setLoginOpen(false);
        }}
      />
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
