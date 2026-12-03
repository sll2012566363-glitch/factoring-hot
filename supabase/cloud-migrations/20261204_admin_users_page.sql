-- 云库（WorkBuddy 云服务）变更记录 —— 2026-12-04（第三份，分页）
--
-- 这份文件记录的是**云库**的变更，不是内容库（Supabase）。
-- 云库没有 CI 迁移通道，本文件是**记录**，不能整段执行（工具一次只接受一条语句）。
--
-- 背景：平台自带的 admin_users() 是无参数函数，一次返回全部 profiles，
-- 而且每一行都挂两个 count 子查询（article_views / article_likes）。
-- 用户只有 2 个时毫无感觉；上千个时就是「拉全表 + 2000 次子查询 + 一个巨大的 JSON」。
--
-- 不去改 admin_users()：它是平台生成的，重生成就会被覆盖。
-- 另建一个分页版本，应用改调这个。

-- ── 1. 分页版用户列表 ────────────────────────────────────────────────
-- 三个关键点：
--   ① count(*) OVER () 让总数跟数据一起回来，省掉第二次 count 查询；
--      它在 LIMIT 之前算出，所以数的是「符合条件的全部」，不是当前页。
--   ② ORDER BY 必须带第二排序键 user_id。只按 last_seen_at 排时，同一时刻的几行
--      顺序由数据库自由决定，翻页会出现某行重复出现、另一行永远翻不到。
--      加 NULLS LAST 是因为 last_seen_at 可空（刚建号还没登录过）。
--   ③ 搜索是 ILIKE 四列，空串/null 一律当没搜索（nullif + btrim）。
CREATE OR REPLACE FUNCTION public.admin_users_page(
  p_limit integer DEFAULT 25,
  p_offset integer DEFAULT 0,
  p_search text DEFAULT NULL
)
RETURNS TABLE (
  user_id text, display_name text, email text, phone text, role text, status text,
  created_at timestamptz, last_seen_at timestamptz, view_count bigint, like_count bigint,
  total_count bigint
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_limit integer := LEAST(GREATEST(coalesce(p_limit, 25), 1), 200);
        v_offset integer := GREATEST(coalesce(p_offset, 0), 0);
        v_q text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  v_q := nullif(btrim(coalesce(p_search, '')), '');
  RETURN QUERY
    SELECT p.user_id, p.display_name, p.email, p.phone, p.role, p.status,
           p.created_at, p.last_seen_at,
           (SELECT count(*) FROM public.article_views v WHERE v.owner_id = p.user_id)::bigint,
           (SELECT count(*) FROM public.article_likes l WHERE l.owner_id = p.user_id)::bigint,
           count(*) OVER () AS total_count
      FROM public.profiles p
     WHERE v_q IS NULL
        OR p.display_name ILIKE '%' || v_q || '%'
        OR p.email ILIKE '%' || v_q || '%'
        OR p.phone ILIKE '%' || v_q || '%'
        OR p.org ILIKE '%' || v_q || '%'
     ORDER BY p.last_seen_at DESC NULLS LAST, p.user_id
     LIMIT v_limit OFFSET v_offset;
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_users_page(integer, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_users_page(integer, integer, text) TO authenticated, anon;

-- ── 2. 实测结论（2026-12-04） ────────────────────────────────────────
-- 匿名调用 → 400 {"message":"forbidden"}                     ✓ 进了函数被挡住
-- 等价的 SELECT，LIMIT 1 OFFSET 1 → 返回第 2 行，total_count=2  ✓ 分页与总数都对
-- 搜不中的词（ZZZNOMATCH）→ 0 行                             ✓
--
-- ── 3. 应用侧要注意的两件事 ──────────────────────────────────────────
-- · 空结果集里没有行可挂 count(*) OVER()，所以 total 从「第一行」取，
--   没有行时应用必须落到 0，不能读 undefined 显示成 NaN。
-- · 页码要在客户端夹一次（src/lib/paging.ts 的 clampPage）：
--   删到只剩一页时若还停在第 2 页，offset 会越过总行数，表格空着像数据丢了。
