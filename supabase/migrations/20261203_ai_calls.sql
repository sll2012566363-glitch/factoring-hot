-- 2026-12-03: 模型调用记账。
--
-- 背景：2026-11-19 起模型账号未实名，所有调用 403，打分整轮降级成规则通道，
-- 但降级被当作正常路径，每个 run 都标 success，连续两周无人察觉。事后想统计
-- 「这两周花了多少、失败多少次、延迟多少」时，数据一个都没留——因为每次调用
-- 拿到 usage 就丢掉了。
--
-- 这张表只记用量与结果，不记 prompt 与正文：分析用不上，多存一份内容反而
-- 扩大泄露面。

create table if not exists public.ai_calls (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  purpose text not null check (purpose in ('pre_filter', 'score', 'probe')),
  model text not null,
  ok boolean not null,
  latency_ms integer not null check (latency_ms >= 0),
  status_code integer,
  prompt_tokens integer,
  completion_tokens integer,
  total_tokens integer,
  batch_size integer not null default 1,
  article_id text,
  error text
);

comment on table public.ai_calls is
  '模型调用记账：用量、延迟、成败。仅 service_role 可读写（开启 RLS 且不建 policy）';
comment on column public.ai_calls.purpose is '调用用途：pre_filter 预筛复核 / score 五维打分 / probe 探活';
comment on column public.ai_calls.batch_size is '这一批处理了几篇（预筛是批量调用）';
comment on column public.ai_calls.error is '失败原因，截断 300 字';

create index if not exists idx_ai_calls_created_at
  on public.ai_calls (created_at desc);
create index if not exists idx_ai_calls_purpose_created
  on public.ai_calls (purpose, created_at desc);

-- 后台与脚本都走 service_role；开启 RLS 且不给 anon/authenticated 任何 policy，
-- 避免这张表被前端匿名 key 直接读到调用量与失败详情。
alter table public.ai_calls enable row level security;

-- 分析页按天按用途汇总，省得每次都在服务端聚合。
create or replace view public.ai_usage_daily as
select
  (created_at at time zone 'Asia/Shanghai')::date as day,
  purpose,
  model,
  count(*)                                      as calls,
  count(*) filter (where not ok)                as failures,
  coalesce(sum(prompt_tokens), 0)               as prompt_tokens,
  coalesce(sum(completion_tokens), 0)           as completion_tokens,
  coalesce(sum(total_tokens), 0)                as total_tokens,
  round(avg(latency_ms))                        as avg_latency_ms,
  max(latency_ms)                               as max_latency_ms
from public.ai_calls
group by 1, 2, 3;

comment on view public.ai_usage_daily is '按天 × 用途 × 模型的调用量与 token 汇总';
