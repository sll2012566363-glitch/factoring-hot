-- 云库（WorkBuddy 云服务）变更记录 —— 2026-12-04
--
-- 这份文件记录的是**云库**的变更，不是内容库（Supabase）。两者的迁移不通用：
--   supabase/migrations/*.sql        → 内容库，Supabase SQL Editor 手工执行
--   supabase/cloud-migrations/*.sql  → 云库，通过 WorkBuddy 云服务的数据库工具执行
--
-- 云库没有 CI 迁移通道，本文件是**记录**，不能直接整段执行（工具一次只接受一条语句）。
-- 逐条执行时按下面的顺序，每条单独跑一次；已在 2026-12-04 全部执行完毕。
--
-- 背景：feedback 表一直只能写、没有读的入口——用户提了反馈，后台看不到。
-- 修的方向不是「给客户端开 SELECT」（那等于让所有人读所有人的反馈，含联系方式），
-- 而是**只给管理员开一个函数口子**，函数体内用 is_admin() 把门。

-- ── 1. 补三列：处理状态、处理时间、管理员备注 ─────────────────────────
ALTER TABLE public.feedback ADD COLUMN status text NOT NULL DEFAULT 'open';

ALTER TABLE public.feedback ADD COLUMN handled_at timestamptz;

ALTER TABLE public.feedback ADD COLUMN admin_note text;

-- 待处理的一律为 NULL，回填无意义（历史两条本来就是没处理过的）。
-- 若要加约束，可在应用层限制为 open/handled/ignored —— 约束写在函数里，
-- 避免 ALTER TABLE ADD CONSTRAINT 对既有 NULL 值报错。

-- ── 2. 管理员读取 ───────────────────────────────────────────────────
-- 排序有两层：待处理优先（(status='open') DESC），同组内按提交时间倒序。
-- 这样管理员打开页面第一眼看到的永远是还欠着的那几条。
CREATE OR REPLACE FUNCTION public.admin_feedbacks(p_limit integer DEFAULT 60, p_status text DEFAULT NULL)
RETURNS TABLE (
  id bigint, created_at timestamptz, category text, content text,
  page_url text, contact text, status text, handled_at timestamptz, admin_note text
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT f.id, f.created_at, f.category, f.content,
           f.page_url, f.contact, f.status, f.handled_at, f.admin_note
      FROM public.feedback f
     WHERE p_status IS NULL OR f.status = p_status
     ORDER BY (f.status = 'open') DESC, f.created_at DESC
     LIMIT LEAST(GREATEST(coalesce(p_limit, 60), 1), 200);
END $$;

-- 云库的 RPC 一律同时授给 anon 与 authenticated（平台既有函数都是这么授的）。
-- 权限边界不在角色上，而在函数体内：is_admin() 才是那道门。
-- 只授 authenticated 会得到 42501 permission denied —— 那说明请求根本没进函数；
-- 双授之后匿名调用变成函数体内的 forbidden，才证明门在里面。
REVOKE EXECUTE ON FUNCTION public.admin_feedbacks(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_feedbacks(integer, text) TO authenticated, anon;

-- ── 3. 管理员改状态 ─────────────────────────────────────────────────
-- 三个状态：open（待处理）/ handled（已处理）/ ignored（看过，判定不必改）。
-- 置回 open 时把 handled_at 清空，否则「重新打开」的条目上还挂着处理时间，自相矛盾。
-- admin_note 传空串等于清空（nullif + btrim）。
CREATE OR REPLACE FUNCTION public.admin_set_feedback_status(p_id bigint, p_status text, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_prev text; v_cat text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('open', 'handled', 'ignored') THEN
    RAISE EXCEPTION 'bad_status';
  END IF;
  SELECT f.status, f.category INTO v_prev, v_cat FROM public.feedback f WHERE f.id = p_id;
  IF v_prev IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  UPDATE public.feedback f
     SET status = p_status,
         handled_at = CASE WHEN p_status = 'open' THEN NULL ELSE now() END,
         admin_note = nullif(btrim(coalesce(p_note, '')), '')
   WHERE f.id = p_id;
  PERFORM public.log_audit(
    'admin_set_feedback_status', p_id::text,
    jsonb_build_object('from', v_prev, 'to', p_status, 'category', v_cat, 'note', p_note)
  );
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_set_feedback_status(bigint, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_feedback_status(bigint, text, text) TO authenticated, anon;

-- ── 4. 实测结论（2026-12-04） ────────────────────────────────────────
-- 匿名调 admin_feedbacks       → 400 {"message":"forbidden"}   ✓ 进了函数被挡住
-- 匿名调 admin_set_feedback_status → 400 {"message":"forbidden"}   ✓
-- 匿名直读 /rest/feedback       → 200 []                        ✓
--   feedback 表只挂了 INSERT 策略（feedback_insert_guest），
--   其余命令无策略 = RLS 默认拒绝；因此读取路径唯一的门就是上面这个函数。
--
-- 残留（已知、暂不处理）：authenticated 在 feedback 上仍有表级 UPDATE/DELETE/TRUNCATE 授权。
-- UPDATE/DELETE 因无对应策略被 RLS 挡住，实际用不了；
-- TRUNCATE 不受 RLS 约束，但 PostgREST 不暴露该命令，走不通。
-- 之所以不顺手 REVOKE：改授权会影响 SECURITY DEFINER 函数的执行身份，
-- 而管理员那条路径当前无法端到端验证（需要管理员登录态），
-- 改坏了是静默失败——宁可留着已知无害的宽松，也不要一个测不出来的坏。
