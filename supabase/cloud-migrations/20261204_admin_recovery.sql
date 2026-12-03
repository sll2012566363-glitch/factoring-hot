-- 云库（WorkBuddy 云服务）变更记录 —— 2026-12-04（第二份，主题独立）
--
-- 这份文件记录的是**云库**的变更，不是内容库（Supabase）。
-- 云库没有 CI 迁移通道，本文件是**记录**，不能整段执行（工具一次只接受一条语句）。
--
-- 背景：站点只有 1 个管理员。库里本来就有三道门禁挡住「把最后一位管理员弄没」：
--   admin_set_role   → cannot demote yourself / cannot remove last admin
--   admin_set_status → cannot disable yourself / cannot disable last admin
--   delete_my_account→ cannot_delete_last_admin
-- 前端也把「改自己角色」「停自己」的按钮 disabled 了。
-- 所以「手滑一点就进不去」这条路已经封住了。
--
-- 剩下的真风险是另一类：管理员账号本身失效（换了微信/手机号、原身份登不进来），
-- 这时库里仍有 admin 行，但没人能登进后台——门禁再好也没用，因为没人拿着钥匙。
-- 这才是本文件要解的：一个**只在没有任何在职管理员时才开门**的自愈通道。

-- ── 1. 孤儿状态下自领管理员 ─────────────────────────────────────────
-- 三道闸：
--   ① 必须已登录（current_uid() 非空），匿名永远拿不到；
--   ② 必须已有 profiles 行（还没建号的人不能凭空提权）；
--   ③ 在职管理员数必须为 0 —— 只要还有一个人在管，这个函数就只会报 admin_exists。
-- 加 advisory lock 是因为「两个人同时点」时，两边都在 count=0 那个瞬间通过检查，
-- 会把两个账号都提成管理员。锁住之后只可能有一个成功。
CREATE OR REPLACE FUNCTION public.claim_admin_when_orphaned()
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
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
END $$;

REVOKE EXECUTE ON FUNCTION public.claim_admin_when_orphaned() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_admin_when_orphaned() TO authenticated, anon;

-- ── 2. 实测结论（2026-12-04） ────────────────────────────────────────
-- 匿名调用 → 400 {"message":"not authenticated"}   ✓ 进了函数，卡在身份这道闸
-- 已登录且存在管理员时 → admin_exists（界面上显示「站点还有在职管理员，不需要恢复」）
--
-- ── 3. 真锁死时还有更直接的一条路（不依赖本函数） ─────────────────────
-- 云库的数据库工具走管理员角色，绕过 RLS。若连登录都进不去，
-- 直接在 SQL 里把某个账号提成管理员即可（把 <user_id> 换成 profiles 里的 user_id）：
--
--   UPDATE public.profiles SET role = 'admin', status = 'active' WHERE user_id = '<user_id>';
--
-- 这条语句同时是上面那个函数的兜底：函数是给「还能登录、但没有管理权限」的人用的，
-- SQL 是给「连这个人都没有」的运维用的。
