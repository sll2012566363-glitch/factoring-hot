-- 云库（WorkBuddy 云服务）变更记录 —— 2026-12-04（第四份，API Key）
--
-- 这份文件记录的是**云库**的变更，不是内容库（Supabase）。
-- 云库没有 CI 迁移通道，本文件是**记录**，不能整段执行（工具一次只接受一条语句）。
--
-- 背景：写接口原来只有一把 env `API_KEY`，是「万能钥匙」——
-- 分不清谁在调、泄露了只能全区改环境变量重发、也没有最后使用时间可查。
-- 读接口则完全匿名，谁都能打到 60 次/分钟的上限。
--
-- 这次加一张 api_keys 表，把两件事一起解决：
--   读：带有效 key 就按 key 单独计数并提额（默认顶格 600），不带还是匿名那一档
--   写：必须带 key 且要有 write 权限；env 主密钥保留为过渡期的兜底
--
-- 三条设计原则：
--   ① 明文只出现一次。库里只存 sha256(key)，事后取不回来，丢了就吊销重签。
--   ② 哈希算的是**完整 key**（含前缀），一次唯一索引就能命中，不用「先按前缀找候选再逐个比」。
--   ③ 格式不合法的 key 不查库。否则随便一段垃圾字符串都能消耗一次云库请求。

-- ── 1. 表 ────────────────────────────────────────────────────────────
CREATE TABLE public.api_keys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL DEFAULT ARRAY['read']::text[],
  rate_limit integer,
  status text NOT NULL DEFAULT 'active',
  note text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  call_count bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz
);

-- RLS 打开且**不建任何策略** = 客户端一律拒绝；读写只走下面的 SECURITY DEFINER 函数。
-- 这一点很关键：表里虽然没有明文，但 key_hash 泄露等于给了离线爆破的靶子，
-- 而且 label / scopes 本身就是情报。
ALTER TABLE public.api_keys ENABLE ROW LEVEL SECURITY;

-- ── 2. 验签（应用每次请求都真查一次，不缓存，吊销即刻生效）──────────────
-- 用 UPDATE ... RETURNING 一步完成「确认有效 + 记账 + 取回权限」：
-- 只有 status='active' 的行会被更新，所以查不到就等于无效/已吊销，不需要另跑 SELECT。
-- last_used_at 60 秒内不重复写，避免每个请求都产生一次行更新。
CREATE OR REPLACE FUNCTION public.verify_api_key(p_hash text)
RETURNS TABLE (id bigint, label text, scopes text[], rate_limit integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_row public.api_keys;
BEGIN
  IF p_hash IS NULL OR length(p_hash) < 32 THEN RETURN; END IF;
  UPDATE public.api_keys k
     SET call_count = k.call_count + 1,
         last_used_at = CASE
           WHEN k.last_used_at IS NULL OR k.last_used_at < now() - interval '60 seconds' THEN now()
           ELSE k.last_used_at END
   WHERE k.key_hash = p_hash AND k.status = 'active'
   RETURNING * INTO v_row;
  IF v_row.id IS NULL THEN RETURN; END IF;
  id := v_row.id;
  label := v_row.label;
  scopes := v_row.scopes;
  rate_limit := v_row.rate_limit;
  RETURN NEXT;
END $$;

REVOKE EXECUTE ON FUNCTION public.verify_api_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.verify_api_key(text) TO authenticated, anon;

-- ── 3. 管理端：列表 / 签发 / 吊销（三处都用 is_admin() 把门）────────────
CREATE OR REPLACE FUNCTION public.admin_api_keys(p_limit integer DEFAULT 100)
RETURNS TABLE (
  id bigint, label text, key_prefix text, scopes text[], rate_limit integer,
  status text, note text, created_at timestamptz, last_used_at timestamptz,
  call_count bigint, revoked_at timestamptz
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT k.id, k.label, k.key_prefix, k.scopes, k.rate_limit,
           k.status, k.note, k.created_at, k.last_used_at, k.call_count, k.revoked_at
      FROM public.api_keys k
     ORDER BY (k.status = 'active') DESC, k.created_at DESC
     LIMIT LEAST(GREATEST(coalesce(p_limit, 100), 1), 200);
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_api_keys(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_api_keys(integer) TO authenticated, anon;

-- 签发：只收前缀与哈希，明文在应用侧生成、只回给调用者一次。
-- p_scopes 没有默认值 —— 让「给什么权限」必须显式写出来，别指望默认。
CREATE OR REPLACE FUNCTION public.admin_create_api_key(
  p_label text, p_prefix text, p_hash text, p_scopes text[], p_rate_limit integer DEFAULT NULL, p_note text DEFAULT NULL
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_id bigint; v_scopes text[];
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_label IS NULL OR btrim(p_label) = '' THEN RAISE EXCEPTION 'label_required'; END IF;
  IF p_hash IS NULL OR length(p_hash) < 32 THEN RAISE EXCEPTION 'bad_hash'; END IF;
  IF EXISTS (SELECT 1 FROM public.api_keys k WHERE k.key_hash = p_hash) THEN RAISE EXCEPTION 'duplicate_key'; END IF;
  SELECT coalesce(array_agg(DISTINCT s), ARRAY['read']::text[]) INTO v_scopes
    FROM unnest(coalesce(p_scopes, ARRAY['read']::text[])) s
   WHERE s IN ('read', 'write');
  IF v_scopes IS NULL OR array_length(v_scopes, 1) IS NULL THEN RAISE EXCEPTION 'bad_scope'; END IF;
  INSERT INTO public.api_keys (label, key_prefix, key_hash, scopes, rate_limit, note, created_by)
  VALUES (btrim(p_label), coalesce(p_prefix, ''), p_hash, v_scopes,
          CASE WHEN p_rate_limit IS NULL THEN NULL ELSE LEAST(GREATEST(p_rate_limit, 10), 600) END,
          nullif(btrim(coalesce(p_note, '')), ''), public.current_uid())
  RETURNING id INTO v_id;
  PERFORM public.log_audit('admin_create_api_key', v_id::text,
    jsonb_build_object('label', btrim(p_label), 'prefix', p_prefix, 'scopes', v_scopes));
  RETURN v_id;
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_create_api_key(text, text, text, text[], integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_api_key(text, text, text, text[], integer, text) TO authenticated, anon;

CREATE OR REPLACE FUNCTION public.admin_revoke_api_key(p_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_label text;
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT k.label INTO v_label FROM public.api_keys k WHERE k.id = p_id;
  IF v_label IS NULL THEN RAISE EXCEPTION 'not_found'; END IF;
  UPDATE public.api_keys k
     SET status = 'revoked', revoked_at = now()
   WHERE k.id = p_id AND k.status <> 'revoked';
  PERFORM public.log_audit('admin_revoke_api_key', p_id::text, jsonb_build_object('label', v_label));
END $$;

REVOKE EXECUTE ON FUNCTION public.admin_revoke_api_key(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_revoke_api_key(bigint) TO authenticated, anon;

-- ── 4. 实测结论（2026-12-04，用一把 rate_limit=12 的临时 key）──────────
-- 匿名调四个管理函数        → forbidden                     ✓
-- verify_api_key 用假 hash  → 200 []（查不到，不是报错）      ✓
-- 带 key 连打读接口         → 前 12 次 200，第 13 次 429     ✓ 按 key 提额生效
-- 同 IP 不带 key            → 200                            ✓ 分桶独立，互不牵连
-- 写接口：不带 key → 401 missing_key；带有效 key → 放行到业务校验（400 articleIds）
-- 写接口：只读 key → 403 scope_denied（消息里带 key 的用途，方便对号）
-- 吊销后立刻再打            → 401 key_rejected（读与写都一样，无缓存延迟）
--
-- ── 5. 应用侧的两处反向策略（别改反了）────────────────────────────────
-- 读接口：云库查不通 → 退回匿名（fail-open）。提额是加分项，不能因为抖动把所有人拦死。
-- 写接口：云库查不通 → 503（fail-closed）。无法确认身份时放行，等于写接口敞开。
