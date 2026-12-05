'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cloud, type Profile } from '@/lib/cloud';
import { ensureProfile, loadMyProfile, recordLogin, type LoginMethod } from '@/lib/account';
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
  /** 已注册但还没激活（status='pending'）：能读，不能点赞/收藏。 */
  isPending: boolean;
  /** 账号被停用时非空：已强制登出，页面顶部据此提示原因。 */
  blockedMessage: string;
  clearBlocked: () => void;
  /** 非主动登出导致登录态丢失（过期 / 被别处签退），顶部提示「重新登录」 */
  sessionExpired: boolean;
  clearExpired: () => void;
  loginOpen: boolean;
  openLogin: () => void;
  closeLogin: () => void;
  refreshProfile: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/** 从登录态里的联系方式猜登录方式。微信登录的 uid 形如 `wx:`。 */
function guessLoginMethod(session: SessionLike): LoginMethod {
  const id = session.user.id || '';
  // `wb:` = WorkBuddy 账号（库里 last_login_method 实测就是这个值）。
  // `wx:` = 微信。`wu:` 是云库给出的另一种联合登录前缀，库里那条 `wu:` 档案
  // 从未成功记过登录方式、无从反查，按命名对仗推断为微信侧（wechat user）。
  // 推断可能不准，但它只决定「首次登录记什么」，且后台展示优先用库里已记录的值。
  if (id.startsWith('wx:') || id.startsWith('wu:')) return 'wechat';
  if (session.user.phone) return 'phone';
  if (session.user.email) return 'email';
  return 'workbuddy';
}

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
  const [sessionExpired, setSessionExpired] = useState(false);

  // 区分「用户自己点了退出」与「登录态自己没了」：只有后者才弹重新登录提示
  const manualSignOut = useRef(false);
  const wasSignedIn = useRef(false);

  /** 返回 true 表示这次确实建立了一个可用登录态（用于决定要不要记一次登录） */
  const applySession = useCallback(async (nextSession: SessionLike | null): Promise<boolean> => {
    setSession(nextSession);
    wasSignedIn.current = Boolean(nextSession);
    if (!nextSession) {
      setProfile(null);
      setLoading(false);
      return false;
    }
    const ensured = await ensureProfile(nextSession);
    const resolved = ensured ?? (await loadMyProfile(nextSession.user.id));

    // 账号被停用：登录态本身是云库签发的，前端拦不住「签发」，
    // 但可以把人立刻踢出去并说明原因。真正的门是库里的 RLS（写入策略要求 status='active'）。
    //
    // 注意只踢 disabled，不踢 pending：pending 是「刚注册、还没拿到邀请码」，
    // 它本来就该能进来看看，只是点赞收藏会被 RLS 挡住。把 pending 也踢掉的话，
    // 用户会以为注册失败，连「去哪要邀请码」这句提示都看不到。
    if (resolved && resolved.status === 'disabled') {
      try {
        await cloud.auth.signOut();
      } catch {
        // 断网也必须能登出，本地状态照清
      }
      setSession(null);
      setProfile(null);
      setLoading(false);
      setBlockedMessage('这个账号已被停用，无法继续使用。如需恢复，请联系站点负责人。');
      return false;
    }

    setBlockedMessage('');
    setProfile(resolved);
    setLoading(false);
    return true;
  }, []);

  /**
   * 登录成功后的收尾：先落档案，再记一条登录痕迹。
   * 被停用的账号 applySession 会返回 false，那种情况不记「登录成功」。
   */
  const commitLogin = useCallback(async (nextSession: SessionLike) => {
    const ok = await applySession(nextSession);
    if (ok) await recordLogin(guessLoginMethod(nextSession));
  }, [applySession]);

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
              if (!cancelled) await commitLogin(result.data as SessionLike);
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
        // 不是自己点的退出（换票失败、别处签退、被停用）才提示重新登录
        const passive = !manualSignOut.current;
        const was = wasSignedIn.current;
        manualSignOut.current = false;
        wasSignedIn.current = false;
        setSession(null);
        setProfile(null);
        setLoading(false);
        if (passive && was) setSessionExpired(true);
      } else if (event === 'SIGNED_IN') {
        const next = nextSession as SessionLike | null;
        if (next) void commitLogin(next);
      } else if (event === 'USER_UPDATED') {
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
    // 自己点的退出不该弹「登录已失效」
    manualSignOut.current = true;
    setSessionExpired(false);
    try {
      await cloud.auth.signOut();
    } finally {
      wasSignedIn.current = false;
      setSession(null);
      setProfile(null);
    }
  }, []);

  /**
   * 兜底：切回标签页时探一次登录态。
   * 手机上把页面挂后台几小时、token 静默过期是最常见的场景，
   * 光靠 SIGNED_OUT 事件有时等不到，用户会以为还登录着，一操作就报错。
   */
  useEffect(() => {
    async function checkOnVisible() {
      if (document.visibilityState !== 'visible' || !wasSignedIn.current) return;
      try {
        const { data } = await cloud.auth.getSession();
        if (!data) {
          wasSignedIn.current = false;
          setSession(null);
          setProfile(null);
          setSessionExpired(true);
        }
      } catch {
        // 断网时不误判，等下次
      }
    }
    document.addEventListener('visibilitychange', checkOnVisible);
    return () => document.removeEventListener('visibilitychange', checkOnVisible);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      session,
      accessToken: session?.accessToken ?? null,
      profile,
      loading,
      isAdmin: profile?.role === 'admin' && profile.status === 'active',
      isPending: profile?.status === 'pending',
      blockedMessage,
      clearBlocked: () => setBlockedMessage(''),
      sessionExpired,
      clearExpired: () => setSessionExpired(false),
      loginOpen,
      openLogin: () => setLoginOpen(true),
      closeLogin: () => setLoginOpen(false),
      refreshProfile,
      signOut,
    }),
    [session, profile, loading, blockedMessage, sessionExpired, loginOpen, refreshProfile, signOut]
  );

  return (
    <AuthContext.Provider value={value}>
      {blockedMessage ? (
        <div className="auth-blocked" role="alert">
          <span>{blockedMessage}</span>
          <button type="button" onClick={() => setBlockedMessage('')}>知道了</button>
        </div>
      ) : sessionExpired ? (
        <div className="auth-blocked is-expired" role="alert">
          <span>登录状态已失效，重新登录即可继续——当前页面不会丢。</span>
          <button
            type="button"
            onClick={() => {
              setSessionExpired(false);
              setLoginOpen(true);
            }}
          >
            重新登录
          </button>
          <button type="button" onClick={() => setSessionExpired(false)}>稍后</button>
        </div>
      ) : null}
      {children}
      <LoginPanel
        open={loginOpen}
        onClose={() => setLoginOpen(false)}
        onSignedIn={async (next) => {
          setSessionExpired(false);
          await commitLogin(next as SessionLike);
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
