-- 云库（WorkBuddy 云服务）变更记录 —— 2026-12-03
--
-- 这份文件记录的是**云库**的变更，不是内容库（Supabase）。两者的迁移不通用：
--   supabase/migrations/*.sql   → 内容库，Supabase SQL Editor 手工执行
--   supabase/cloud-migrations/*.sql → 云库，通过 WorkBuddy 云服务的数据库工具执行
--
-- 云库没有 CI 迁移通道，本文件是**记录**，不能直接整段执行（工具一次只接受一条语句）。
-- 逐条执行时按下面的顺序，每条单独跑一次；已在 2026-12-03 全部执行完毕。

-- ── 1. 审计表（服务端只写）────────────────────────────────────────────
-- RLS 打开但**不建任何策略** = 客户端一律拒绝；写入只发生在 SECURITY DEFINER 函数内部。
CREATE TABLE public.audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  actor_id text,
  actor_name text,
  actor_role text,
  action text NOT NULL,
  target_id text,
  detail jsonb
);

COMMENT ON TABLE public.audit_logs IS '登录与后台操作审计（服务端只写，客户端无权限）';

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS audit_logs_created_at_idx ON public.audit_logs (created_at DESC);

-- ── 2. 停用账号的判定函数 ──────────────────────────────────────────────
-- 此前只有 is_admin() 校验 status='active'，普通用户的写入策略完全不看状态，
-- 所以「停用」只剥夺了管理权限，被停用的人照样能点赞、照样产生阅读记录。
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.user_id = public.current_uid() AND p.status = 'active'
  )
$$;

-- ── 3. 审计写入器 ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_audit(
  p_action text, p_target_id text DEFAULT NULL, p_detail jsonb DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid text := public.current_uid(); v_name text; v_role text;
BEGIN
  IF p_action IS NULL OR p_action = '' THEN RETURN; END IF;
  SELECT p.display_name, p.role INTO v_name, v_role FROM public.profiles p WHERE p.user_id = v_uid;
  INSERT INTO public.audit_logs (actor_id, actor_name, actor_role, action, target_id, detail)
  VALUES (v_uid, v_name, v_role, p_action, p_target_id, p_detail);
END $$;

-- 客户端不得直接调用（否则可以伪造审计条目）
REVOKE EXECUTE ON FUNCTION public.log_audit(text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- ── 4. 登录审计：ensure_profile 增加三种记录 ──────────────────────────
-- signup（首次建号）/ login（距上次 > 8 小时，避免每刷新一次页面记一条）
-- / login_blocked（被停用账号每次尝试都记，这是判断有人在硬试的信号）
CREATE OR REPLACE FUNCTION public.ensure_profile(
  p_name text DEFAULT ''::text, p_email text DEFAULT ''::text, p_phone text DEFAULT ''::text
) RETURNS public.profiles LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_uid text := public.current_uid();
  v_row public.profiles;
  v_first boolean;
  v_prev_seen timestamptz;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  PERFORM pg_advisory_xact_lock(918273645);
  SELECT * INTO v_row FROM public.profiles WHERE user_id = v_uid;
  IF FOUND THEN
    v_prev_seen := v_row.last_seen_at;
    UPDATE public.profiles
       SET display_name = COALESCE(NULLIF(p_name, ''), display_name),
           email = COALESCE(NULLIF(p_email, ''), email),
           phone = COALESCE(NULLIF(p_phone, ''), phone),
           last_seen_at = now()
     WHERE user_id = v_uid
     RETURNING * INTO v_row;
    IF v_row.status <> 'active' THEN
      PERFORM public.log_audit('login_blocked', NULL, jsonb_build_object('status', v_row.status));
    ELSIF v_prev_seen IS NULL OR v_prev_seen < now() - interval '8 hours' THEN
      PERFORM public.log_audit('login');
    END IF;
    RETURN v_row;
  END IF;
  SELECT NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin') INTO v_first;
  INSERT INTO public.profiles (user_id, display_name, email, phone, role, status)
  VALUES (v_uid, COALESCE(p_name, ''), COALESCE(p_email, ''), COALESCE(p_phone, ''),
          CASE WHEN v_first THEN 'admin' ELSE 'member' END, 'active')
  RETURNING * INTO v_row;
  PERFORM public.log_audit('signup', NULL, jsonb_build_object('role', v_row.role));
  RETURN v_row;
END $$;

-- ── 5. 管理员操作审计 ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_set_role(p_user_id text, p_role text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_role NOT IN ('member','admin') THEN RAISE EXCEPTION 'invalid role'; END IF;
  IF p_user_id = auth.uid() AND p_role <> 'admin' THEN RAISE EXCEPTION 'cannot demote yourself'; END IF;
  IF p_role = 'member'
     AND (SELECT count(*) FROM public.profiles WHERE role = 'admin' AND status = 'active') <= 1
     AND EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_user_id AND role = 'admin')
  THEN RAISE EXCEPTION 'cannot remove last admin'; END IF;
  UPDATE public.profiles SET role = p_role WHERE user_id = p_user_id;
  PERFORM public.log_audit('admin_set_role', p_user_id, jsonb_build_object('role', p_role));
END $$;

CREATE OR REPLACE FUNCTION public.admin_set_status(p_user_id text, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_status NOT IN ('active','disabled') THEN RAISE EXCEPTION 'invalid status'; END IF;
  IF p_user_id = auth.uid() AND p_status = 'disabled' THEN RAISE EXCEPTION 'cannot disable yourself'; END IF;
  IF p_status = 'disabled'
     AND EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_user_id AND role = 'admin')
     AND (SELECT count(*) FROM public.profiles WHERE role = 'admin' AND status = 'active') <= 1
  THEN RAISE EXCEPTION 'cannot disable last admin'; END IF;
  UPDATE public.profiles SET status = p_status WHERE user_id = p_user_id;
  PERFORM public.log_audit('admin_set_status', p_user_id, jsonb_build_object('status', p_status));
END $$;

-- ── 6. 审计读取（管理员专用，只能读）──────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_audit_logs(p_limit integer DEFAULT 50)
RETURNS TABLE (
  id bigint, created_at timestamptz, actor_id text, actor_name text,
  actor_role text, action text, target_id text, target_name text, detail jsonb
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT a.id, a.created_at, a.actor_id, a.actor_name, a.actor_role,
           a.action, a.target_id, p.display_name, a.detail
      FROM public.audit_logs a
      LEFT JOIN public.profiles p ON p.user_id = a.target_id
     ORDER BY a.created_at DESC
     LIMIT LEAST(GREATEST(coalesce(p_limit, 50), 1), 200);
END $$;

-- 注意：云库的 RPC 一律同时授给 anon 与 authenticated（平台既有函数的实际做法，
-- 例如 admin_overview / admin_users / ensure_profile 都是 anon+authenticated）。
-- 权限边界不在角色上，而在函数体内：is_admin() / current_uid() 才是那道门。
-- 曾经只授 authenticated，实测匿名调用直接拿到 42501 permission denied 而不是 forbidden ——
-- 那说明请求根本没进函数，如果代理对已登录用户仍用 anon 角色，功能会整体失效。
REVOKE EXECUTE ON FUNCTION public.admin_audit_logs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_audit_logs(integer) TO authenticated, anon;

-- ── 7. 账号注销（用户本人发起）────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid text := public.current_uid(); v_role text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  SELECT role INTO v_role FROM public.profiles WHERE user_id = v_uid;
  -- 唯一管理员注销会把站点锁死：没人能再进后台。先交接权限再来。
  IF v_role = 'admin'
     AND (SELECT count(*) FROM public.profiles WHERE role = 'admin' AND status = 'active') <= 1
  THEN RAISE EXCEPTION 'cannot_delete_last_admin'; END IF;
  DELETE FROM public.article_likes WHERE owner_id = v_uid;
  DELETE FROM public.article_views WHERE owner_id = v_uid;
  PERFORM public.log_audit('account_delete', v_uid, jsonb_build_object('role', v_role));
  DELETE FROM public.profiles WHERE user_id = v_uid;
END $$;

REVOKE EXECUTE ON FUNCTION public.delete_my_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated, anon;

-- ── 8. 停用即阻断：写入策略补 is_active_user() ────────────────────────
-- 读策略不动：被停用的人仍能读到自己那一行，前端才可能告诉他「你被停用了」。
DROP POLICY IF EXISTS likes_insert_self ON public.article_likes;
CREATE POLICY likes_insert_self ON public.article_likes
  FOR INSERT TO authenticated, anon
  WITH CHECK (owner_id = public.current_uid() AND public.is_active_user());

DROP POLICY IF EXISTS likes_delete_self ON public.article_likes;
CREATE POLICY likes_delete_self ON public.article_likes
  FOR DELETE TO authenticated, anon
  USING (owner_id = public.current_uid() AND public.is_active_user());

-- 游客（owner_id IS NULL）的阅读计数不受影响
DROP POLICY IF EXISTS views_insert_self_or_guest ON public.article_views;
CREATE POLICY views_insert_self_or_guest ON public.article_views
  FOR INSERT TO authenticated, anon
  WITH CHECK (owner_id IS NULL OR (owner_id = public.current_uid() AND public.is_active_user()));

-- ── 9. AI 调用开关（2026-12-03 追加）──────────────────────────────────
-- 为什么放云库而不是内容库：这里需要「面板一改、下一轮管线立刻生效」，
-- 而云库的 DDL/RPC 可以用工具直接管理；内容库的迁移要走人工执行，不适合承载热配置。
-- 安全性：只有两个布尔值，公开只读不构成风险；写入只能走 admin_set_ai_control()。
CREATE TABLE public.ai_controls (
  purpose text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text,
  note text
);

COMMENT ON TABLE public.ai_controls IS 'AI 调用开关：公开只读，仅管理员可改；管线在 GitHub Actions 里直接读这张表';

ALTER TABLE public.ai_controls ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_controls_read_all ON public.ai_controls;
CREATE POLICY ai_controls_read_all ON public.ai_controls
  FOR SELECT TO authenticated, anon USING (true);

INSERT INTO public.ai_controls (purpose, enabled)
VALUES ('pre_filter', true), ('score', true)
ON CONFLICT (purpose) DO NOTHING;

CREATE OR REPLACE FUNCTION public.admin_set_ai_control(
  p_purpose text, p_enabled boolean, p_note text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  -- 探活不设开关：它是唯一能在模型挂掉当天发现的手段，关掉等于放弃告警。
  IF p_purpose NOT IN ('pre_filter','score') THEN RAISE EXCEPTION 'invalid purpose'; END IF;
  INSERT INTO public.ai_controls (purpose, enabled, updated_at, updated_by, note)
  VALUES (p_purpose, p_enabled, now(), public.current_uid(), p_note)
  ON CONFLICT (purpose) DO UPDATE
    SET enabled = EXCLUDED.enabled,
        updated_at = now(),
        updated_by = EXCLUDED.updated_by,
        note = COALESCE(EXCLUDED.note, public.ai_controls.note);
  PERFORM public.log_audit('admin_set_ai_control', p_purpose, jsonb_build_object('enabled', p_enabled));
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_set_ai_control(text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_ai_control(text, boolean, text) TO authenticated, anon;
