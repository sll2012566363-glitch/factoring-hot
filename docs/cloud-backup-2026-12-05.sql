-- 云库（wbapp_hZW7EJzEdVDNghJsga67y2）2026-12-05 改动前的基准快照
--
-- 用途：本轮为「邀请码制 + 孤儿领养加锁」改造了 ensure_profile 与
-- claim_admin_when_orphaned。万一线上账号体系出问题，用本文件里的原始定义
-- 整段贴回云库 SQL 控制台即可回滚（两个函数都是 CREATE OR REPLACE，覆盖即恢复）。
--
-- 只备份被改动的对象，不是全库快照。建表语句不在其中——本轮只新增 invites 表，
-- 不删改既有表。

-- ─────────────────────────────────────────────────────────────
-- 1. ensure_profile —— 改动前的定义
--    行为：profiles 全表为空时首个注册者落 admin，其余一律 member + active。
-- ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ensure_profile(p_name text DEFAULT ''::text, p_email text DEFAULT ''::text, p_phone text DEFAULT ''::text)
 RETURNS profiles
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid text := public.current_uid();
  v_row public.profiles;
  v_role text;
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

  -- 只有 profiles 全表为空（首次初始化）才允许自动成为管理员。
  -- 其余一律 member：升权只能由在位管理员经 admin_set_role 授予，
  -- 或由本人经 claim_admin_when_orphaned 申请（该函数要求当时无在职管理员）。
  IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN
    v_role := 'admin';
  ELSE
    v_role := 'member';
  END IF;

  INSERT INTO public.profiles (user_id, display_name, email, phone, role, status)
  VALUES (v_uid, COALESCE(p_name, ''), COALESCE(p_email, ''), COALESCE(p_phone, ''), v_role, 'active')
  RETURNING * INTO v_row;

  PERFORM public.log_audit('signup', NULL, jsonb_build_object('role', v_role, 'bootstrap', v_role = 'admin'));
  RETURN v_row;
END
$function$;

-- ─────────────────────────────────────────────────────────────
-- 2. claim_admin_when_orphaned —— 改动前的定义
--    行为：只要当时没有在职管理员，任一有档案的人调用即拿超管。无第二道校验。
-- ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.claim_admin_when_orphaned()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid text := public.current_uid(); v_active integer;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id = v_uid) THEN
    RAISE EXCEPTION 'no_profile';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('claim_admin_when_orphaned'));
  SELECT count(*) INTO v_active FROM public.profiles p WHERE p.role = 'admin' AND p.status = 'active';
  IF v_active > 0 THEN RAISE EXCEPTION 'admin_exists'; END IF;
  UPDATE public.profiles p SET role = 'admin', status = 'active' WHERE p.user_id = v_uid;
  PERFORM public.log_audit('recovery_claim_admin', v_uid, jsonb_build_object('active_admins_before', v_active));
  RETURN 'granted';
END $function$;

-- ─────────────────────────────────────────────────────────────
-- 3. 既有 RLS 策略（本轮不改，仅留档，便于核对新增表的写法是否一致）
-- ─────────────────────────────────────────────────────────────
-- profiles:  profiles_read_self_or_admin  SELECT  (user_id = current_uid()) OR is_admin()
--            profiles_update_admin         UPDATE  is_admin()
-- article_likes / article_favorites：本人可读写，且要求 is_active_user()
-- feedback：  游客可插入（长度 5–2000）
--
-- 注意：is_active_user() 要求 status='active'。所以「新账号默认 disabled」会
-- 自动让点赞/收藏/浏览归属写入被拒——这正是"可读不可写"的实现方式，
-- 不需要在每张表上再加条件。
