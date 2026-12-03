# 保理热讯站 · 管理员账号管理模式与全站功能更新方案

版本：v2.0 完整版　编制：2026-12-03　项目：factoring-hot-news（保理与供应链金融资讯站）

---

## 〇、阅读指引

本文分两部分：

- **第二部分（现状盘点）** 是把系统里现有的每一个数据库对象、接口、脚本、工作流、安全设施列清楚，并登记已发现的缺陷。如果只看结论，读第一节即可。
- **第三部分（管理员模式）** 与 **第四部分（模块更新）** 是设计正文，每条改造都带验收标准与涉及文件，可直接作为开发任务书。
- **第五部分起** 是排期、测试、风险、待决策事项与附录。

文中所有"现状"陈述都来自对代码与云库的实际读取，不是推测；凡未验证的地方都明确标注了"待确认"。

---

## 一、结论摘要

1. **管理员不应是"一个 admin 布尔值"，而应是"四档角色 + 七个权限位"。** 现在 `profiles.role` 只有 `member / admin` 两值，等于所有管理员都是超管，连 AI 密钥都能改。这是当前最要紧的结构性问题。

2. **建号只走邀请制，网站界面不提供任何"成为管理员"的入口。** 而现有 `ensure_profile()` 里有一段逻辑：当库里 `role='admin'` 的行数为 0 时，**下一个注册的人自动成为管理员**。也就是说，只要管理员全被误删或降级，任一注册者即可拿到超管。必须堵掉。

3. **角色变更与停用已能做到"下一次请求即生效"，这是现有架构的强项，设计方案里要刻意保住。** 服务端守卫每次请求重读 `profiles`，角色不进 token，因此**不需要会话吊销设施**——这点比多数同类项目简单，不要因为"看起来不专业"而改成 JWT 自定义声明。

4. **后台接口目前完全没有限流。** `/api/admin/*` 四个路由（含 `ai-models/test`）都没有速率限制，而 `ai-models/test` 会代发真实的大模型请求，等于对外开了一个可以刷额度的接口。这条优先级高于角色改造。

5. **抓取调度的做法是在跟调度器的性质对抗。** GitHub Actions 的 `schedule` 是"尽力而为"的排队调度，社区 2026 年实测延迟在 1.5–4.5 小时量级、丢跑不补跑。现在的方案（一次触发跑 30 轮、每轮 600 秒，靠自触发链接力）能缓解，但代价是长时间占用额度、单点失败带走整条链、日志难读。应改为"外部准点定时器打 `workflow_dispatch`，单次短任务"。

6. **有两处死代码与不一致需要清理。** `src/lib/cluster-events.ts` 走 OpenAI 向量接口（`text-embedding-3-small`），但项目只配了 DeepSeek（无向量能力），且该文件从未被调用；真正在跑的是 `src/scripts/cluster-events.ts`（标题 bigram Jaccard）。前者一旦被误接会静默 `catch` 后返回空数组。

7. **全站十一个模块已逐个对照业界现成做法**，其中"抓取调度""事件聚类""AI 评分""防编造""预算治理"五项有可直接照抄的更优方案。

---

## 二、现状全景盘点

### 2.1 技术栈与部署形态

| 项 | 现状 |
| --- | --- |
| 框架 | Next.js 16（App Router，SSR） |
| 语言 | TypeScript，运行期脚本用 tsx |
| 站点托管 | WorkBuddy 云站点，appId `wbapp_hZW7EJzEdVDNghJsga67y2` |
| 域名 | `factoring-hot-news.app.workbuddy.host` |
| 访问方式 | 必须带 `?sharecode=TBE5HLSLE2`；网关下发 HttpOnly cookie `__wb_rsc`（30 天）后免带；<br>不带 sharecode 一律返回 403 的 HTML「链接不完整」页 |
| 构建启动 | `installCmd = npm ci && npm run build`，`startCmd = npm run start -- -p 3000 -H 0.0.0.0` |
| 管线执行 | GitHub Actions（7 个工作流） |
| 代码托管 | GitHub；沙箱内 `git push` 常被拒，改用 `scripts/push-via-api.sh` 走 Git Data API |

### 2.2 两套数据库与职责边界

这是本项目最需要先讲清楚的一件事：**站点有两套数据库，身份与内容分开存放**。

| | 云库（WorkBuddy Cloud DB） | 内容库（Supabase） |
| --- | --- | --- |
| 存什么 | 身份与运营态：`profiles`、`audit_logs`、`feedback`、`article_likes`、`article_views`、`ai_controls`、`ai_models`、`api_keys` | 内容与管线：`articles`、`sources`、`daily_reports`、`weekly_reports`、`monthly_reports`、`topic_clusters`、`pipeline_runs`、`ai_calls` |
| 谁在写 | 站点运行时（含浏览器端经 RLS 的直写） | 主要是 GitHub Actions 里的脚本，用 service role |
| 鉴权 | RLS + SECURITY DEFINER 函数 | service role 绕过 RLS，公开读走策略 |
| 访问方式 | `fetch(\`${endpoint}/.cloud/database/rest/...\`)`，头带 `x-wb-webapp-access-key` 与 `authorization: Bearer <token>` | `@supabase/supabase-js` |

**由此产生的一条硬约束**：云库的 `is_admin()` 无法跨库调用。所以"内容库里的数据只有管理员能看"这件事，**只能在服务端路由里自己判**，不能指望策略。这是 `src/lib/admin-guard.ts` 存在的原因，也决定了后台的 AI 运营等面板必须走服务端中转。

### 2.3 云库对象清单

**表（8 张）**

| 表 | 字段数 | RLS | 策略数 | 用途 |
| --- | :-: | :-: | :-: | --- |
| `profiles` | 9 | 开 | 2 | 身份主表：`user_id`(PK, default `auth.uid()`)、`display_name`、`email`、`phone`、`org`、`role`、`status`、`created_at`、`last_seen_at` |
| `audit_logs` | 8 | 开 | 0 | `id`、`created_at`、`actor_id`、`actor_name`、`actor_role`、`action`、`target_id`、`detail`(jsonb) |
| `feedback` | 9 | 开 | 1 | 用户反馈：分类、正文、来源页 URL、联系方式、状态、处理时间、管理员备注 |
| `article_likes` | 5 | 开 | 3 | 收藏：`owner_id`、`article_id`、`title`、`is_active`、时间 |
| `article_views` | 9 | 开 | 2 | 阅读记录：可匿名（`owner_id` 为空） |
| `ai_controls` | 5 | 开 | 1 | AI 用途开关（`purpose`、`enabled`） |
| `ai_models` | 13 | 开 | 1 | AI 接入：别名、供应商、`base_url`、`model`、`api_key`、`api_key_hint`、启用、默认 |
| `api_keys` | 13 | 开 | 0 | 对外调用密钥（已从后台 UI 摘除，后端仍在） |

**策略实测清单**

| 表 | 策略名 | 命令 | 表达式 |
| --- | --- | --- | --- |
| `profiles` | `profiles_read_self_or_admin` | SELECT | `user_id = current_uid() OR is_admin()` |
| `profiles` | `profiles_update_admin` | UPDATE | `is_admin()` / `is_admin()` |
| `article_likes` | `likes_read_self_or_admin` | SELECT | `owner_id = current_uid() OR is_admin()` |
| `article_likes` | `likes_insert_self` | INSERT | `owner_id = current_uid() AND is_active_user()` |
| `article_likes` | `likes_delete_self` | DELETE | `owner_id = current_uid() AND is_active_user()` |
| `article_views` | `views_read_self_or_admin` | SELECT | `owner_id = current_uid() OR is_admin()` |
| `article_views` | `views_insert_self_or_guest` | INSERT | `owner_id IS NULL OR (owner_id = current_uid() AND is_active_user())` |
| `feedback` | `feedback_insert_guest` | INSERT | 正文 5–2000 字，分类 1–80 字 |
| `ai_controls` | `ai_controls_read_all` | SELECT | `true`（公开只读） |
| `ai_models` | `ai_models_admin_select` | SELECT | `is_admin()` |

注意三处的设计意图：`audit_logs` 与 `api_keys` 是"RLS 开启 + 零策略"，客户端既读不到也写不了，只能经 SECURITY DEFINER 函数进出；`feedback` 只有 INSERT 策略，读必须走 `admin_feedbacks()`。这是对的，方案里保留。

**SECURITY DEFINER 函数（20 个）**

| 分类 | 函数 | 说明 |
| --- | --- | --- |
| 身份 | `current_uid()`、`is_active_user()`、`is_admin()` | 前两个非 definer；`is_admin()` = `role='admin' AND status='active'` |
| 身份 | `ensure_profile(p_name,p_email,p_phone)` | 建/更新 profile、记登录、首建判定（**有缺陷 D1**） |
| 身份 | `update_my_profile(p_name,p_org)`、`delete_my_account()` | 自助；后者挡最后一个管理员 |
| 身份 | `claim_admin_when_orphaned()` | advisory lock，仅当无在职管理员时放行 |
| 管理 | `admin_users()`、`admin_users_page(p_limit,p_offset,p_search)` | 用户列表，带搜索与窗口计数 |
| 管理 | `admin_set_role(p_user_id,p_role)`、`admin_set_status(p_user_id,p_status)` | 禁自我降级/自我停用，禁移除最后一个管理员 |
| 管理 | `admin_overview()`、`admin_top_articles()`、`admin_recent_activity()` | 概览指标 |
| 管理 | `log_audit(p_action,p_target_id,p_detail)` | 审计写入 |
| 管理 | `admin_audit_logs(p_limit)` | 审计读取（客户端唯一入口） |
| 反馈 | `admin_feedbacks(p_limit,p_status)`、`admin_set_feedback_status()` | 反馈读取与处置 |
| AI | `admin_set_ai_control()`、`admin_create_ai_model()`、`admin_set_ai_model()`、`admin_delete_ai_model()`、`admin_ai_model_key()`、`active_ai_model_public()` | 开关与模型管理；密钥明文只经 `admin_ai_model_key` 出库；`active_ai_model_public` 公开只读且**不含密钥** |
| 密钥 | `admin_api_keys()`、`admin_create_api_key()`、`admin_revoke_api_key()`、`verify_api_key()` | 对外调用密钥（UI 已摘除） |

### 2.4 应用路由清单

**页面（17 个）**

| 路径 | 说明 | 是否需登录 |
| --- | --- | --- |
| `/` | 首页 | 否 |
| `/all` | 全部资讯 | 否 |
| `/topics` | 专题/议题 | 否 |
| `/regions` | 区域视图 | 否 |
| `/article/[id]` | 文章详情 | 否 |
| `/report` | 日报 | 否 |
| `/report/weekly` | 周刊 | 否 |
| `/report/monthly` | 月刊 | 否 |
| `/archive` | 归档（重定向到 `/report`） | 否 |
| `/about` | 关于（信源健康已收进后台） | 否 |
| `/feedback` | 反馈提交 | 否（可匿名） |
| `/changelog` | 更新日志 | 否 |
| `/agent` | 智能体入口 | 否 |
| `/login`、`/login/wechat` | 登录 | — |
| `/account` | 我的（收藏/记录/资料/注销） | 是 |
| `/admin` | 后台（8 个 tab） | 是 + 管理员 |

**API（31 个）**

| 分组 | 路由 |
| --- | --- |
| 后台 | `/api/admin/ai-models/test`、`/api/admin/ai-usage`、`/api/admin/api-keys`、`/api/admin/sources-health` |
| 内容 | `/api/articles`、`/api/articles/[id]`、`/api/articles/wechat-import`、`/api/report`、`/api/weekly`、`/api/monthly` |
| 公开只读 | `/api/public/daily`、`/api/public/daily/[date]`、`/api/public/hot-topics`、`/api/public/items`、`/api/public/version` |
| 对外 v1 | `/api/v1/agent`、`/api/v1/dailies/[date]`、`/api/v1/dailies/latest`、`/api/v1/hot-topics`、`/api/v1/items`、`/api/v1/monthlies/latest`、`/api/v1/weeklies/latest`、`/api/v1/status`、`/api/v1/version` |
| 管线 | `/api/fetch`、`/api/cron/run-pipeline` |
| 其他 | `/api/img-proxy`、`/api/mcp` |

### 2.5 脚本与工作流清单

**脚本（25 个，`src/scripts/`）**

| 分类 | 脚本 |
| --- | --- |
| 抓取 | `fetch-sources.ts`、`init-sources.ts` |
| 预筛评分 | `pre-filter.ts`、`llm-score.ts`、`rescore-full-articles.ts`、`rescreen-keywords.ts`、`reclassify.ts`、`reconcile-selection.ts`、`rebuild-final-pool.ts` |
| 加工 | `enrich-articles.ts`、`cluster-events.ts`、`repair-junk-content.ts`、`audit-content-quality.ts` |
| 报告 | `generate-reports.ts`、`report-if-due.ts`、`purge-premature-reports.ts`、`backfill-missing-reports.ts`、`backfill-nov-reports.ts` |
| 回填 | `backfill-content-quality.ts`、`backfill-excerpts.ts`、`backfill-html.ts`、`backfill-img-proxy.ts`、`backfill-toolbar.ts` |
| 编排 | `run-pipeline.ts`、`cleanup.ts`、`purge-review-signals.ts` |

**工作流（7 个）**

| 工作流 | 触发 | 超时 | 说明 |
| --- | --- | --- | --- |
| `fast-fetch.yml` | `schedule: 23 */6 * * *` + dispatch | 350 分钟 | 一次触发跑多轮（每轮约 600 秒）+ 自触发链（需 `PIPELINE_PAT`，未配置则只剩 6 小时播种） |
| `fetch.yml` | `schedule: 0 18 * * *` + dispatch | 35 分钟 | 全量抓取 |
| `daily-report.yml` | `schedule: 0 10 * * *` + dispatch | 20 分钟 | 10:00 UTC = 18:00 北京 |
| `weekly-report.yml` | `schedule: 0 10 * * 0` + dispatch | 20 分钟 | 周日 18:00 北京 |
| `monthly-report.yml` | `schedule: 0 10 28-31 * *` + dispatch | 20 分钟 | 月末 18:00 北京；含 `date` 语法 bug（**D6**） |
| `score-sentinel.yml` | `schedule: 23 3 * * 1` + dispatch | 20 分钟 | 每周一评分哨兵 |
| `smoke.yml` | 仅 dispatch | — | 冒烟 |

### 2.6 已有安全设施盘点

| 设施 | 状态 | 说明 |
| --- | --- | --- |
| 服务端守卫 | 已有 | `requireCloudAdmin()`：带 token 问云库 `/me` 拿 `sub`，再用同一 token 读本人 profile，要求 `role=admin AND status=active` |
| 网关错误区分 | 已有 | 先判 `content-type`，非 JSON 一律 502，不再把 HTML 403 冒充成"登录失效" |
| RLS | 已有 | 8 张表全开；`audit_logs`/`api_keys` 零策略，只经函数 |
| 列级 GRANT | 已有 | `ai_models` 对 `authenticated` 只授不含 `api_key` 的列 |
| 自我降级保护 | 已有 | `admin_set_role` 禁自我降级、禁移除最后一个管理员 |
| 自我停用保护 | 已有 | `admin_set_status` 同上 |
| 锁死恢复 | 已有 | `claim_admin_when_orphaned` + advisory lock |
| 审计留痕 | 部分 | 有 actor/action/target/detail，缺 IP、UA、请求号、变更前值 |
| 接口限流 | **缺** | 公开接口有（`public-api-utils.checkRateLimit`，用 Upstash Redis），**后台接口一个都没有**（**D2**） |
| 登录日志 | 部分 | `ensure_profile` 记 `login` / `signup` / `login_blocked`，但不含 IP/UA |
| 二次验证 | 缺 | 平台不支持 MFA，只能在应用层自建 |
| 管理员独立入口 | 缺 | 管理员混在「用户」tab 里 |

### 2.7 缺陷登记册

编号规则：D 开头为缺陷，R 开头为风险（尚未构成缺陷的设计隐患）。

| 编号 | 位置 | 现象 | 后果 | 严重度 |
| --- | --- | --- | --- | --- |
| D1 | `ensure_profile()` | `v_first := NOT EXISTS(SELECT 1 FROM profiles WHERE role='admin')`，命中则新用户直接落 `admin` | 管理员归零时，**任一注册者即拿超管** | 严重 |
| D2 | `/api/admin/*` 四个路由 | 无任何速率限制 | `ai-models/test` 可被刷，消耗模型额度；其他接口可被探测 | 高 |
| D3 | `profiles.role` | 无 CHECK 约束，仅业务函数里校验 `p_role NOT IN ('member','admin')` | 直接改表或新增路径时可能落非法值 | 中 |
| D4 | `audit_logs` | 无 IP / UA / request_id / 变更前值 | 事后无法回答"谁从哪改的、改前是什么" | 中 |
| D5 | `src/lib/cluster-events.ts` | 使用 `OPENAI_API_KEY` + `text-embedding-3-small`，从未被调用 | 死代码；误接则静默返回空数组 | 中 |
| D6 | `monthly-report.yml` | `date -u -d "... %-m"` 语法错误（`%-m` 缺 `+`），且 Ubuntu 不支持相对日期 | 该工作流本身跑不通（现靠 `report-if-due` 绕开） | 中 |
| D7 | `api_keys` | UI 已摘除，后端表 + 3 个函数 + 2 个路由仍在 | 无人使用的攻击面；`admin_create_api_key` 仍可被调用 | 中 |
| D8 | `ai_calls` 迁移 | `supabase/migrations/20261203_ai_calls.sql` 未执行 | AI 运营面板顶部持续显示"记账表还没建" | 中 |
| R1 | 调度 | `fast-fetch` 靠 30 轮长挂 + 自触发链 | 额度浪费、单点失败带走整链、日志难读 | 高 |
| R2 | `ai_models` | 无预算断路器 | 一轮失控循环可烧掉整月额度 | 高 |
| R3 | 信源 | 33 个信源 `active=false` | 覆盖不足，且无自动暂停/恢复机制 | 中 |
| R4 | 聚类 | 只要两篇标题相似就合簇，不区分是否同源 | 同一媒体连发两条会被误判为重复 | 中 |
| R5 | 报告 | 整份重生成，无批次号 | 一处出错需整份重跑，引用可能整体漂移 | 中 |
| R6 | 网关 | 云端网关吞掉 404 状态码（soft 404） | 代码正确但外显为 200，影响监控判断 | 低 |

---
## 三、管理员账号管理模式

### 3.1 设计目标与原则

| 目标 | 具体含义 |
| --- | --- |
| 最小权限 | 每个人只拿到完成本职工作所需的权限位，不给"整包" |
| 无自助升权 | 网站界面上不存在任何"让人变成管理员"的入口 |
| 即时生效 | 改角色、停用，下一次请求立刻生效，不等 token 过期 |
| 全程留痕 | 谁、何时、从哪、对谁、改前是什么、改后是什么 |
| 可恢复 | 管理员全失联时，有一条不依赖数据库角色的进入路径 |
| 不复杂化 | 不引入 JWT 自定义声明、不建四表 RBAC、不做会话吊销设施 |

**为什么不建"用户-角色-权限-关联"四张表**：本站管理员规模是 1–3 人。四表 RBAC 的收益在于"角色可自助创建、权限可勾选"，而这两件事在 1–3 人的场景里都是负担——多一层配置就多一处能配错的地方，还容易留下"权限表里有一条谁都说不清的孤儿记录"。业界对这类场景的建议也一致：角色数量保持精简，先按职务定角色，等真的出现第二种分工再升级。

因此采用：**`profiles.role` 存四个枚举值 + 一张权限矩阵**。矩阵的唯一真源放在 TypeScript（`src/lib/admin-permissions.ts`），再由脚本生成与之严格对应的 SQL 函数（见 3.13），避免前后端两套矩阵各说各话。

### 3.2 角色与权限位

**七个权限位**

| 权限位 | 覆盖范围 |
| --- | --- |
| `admin.view` | 进入后台、看概览/趋势/来源统计、处理自己的账号 |
| `content.write` | 信源增删改启停、文章上下架与打标、触发抓取、重生成报告 |
| `feedback.write` | 读用户反馈、改状态、写管理员备注 |
| `ai.operate` | AI 用途开关（`ai_controls`）、看 AI 运营面板与调用记账 |
| `ai.secrets` | 增删改 AI 模型、填/换 API Key、测试连接 |
| `admin.manage` | 建邀请、改角色、停用、看全量用户资料 |
| `audit.read` | 读操作审计日志 |

**四档角色**

| 权限位 / 角色 | `owner` | `editor` | `reviewer` | `viewer` |
| --- | :-: | :-: | :-: | :-: |
| 定位 | 超级管理员（1–2 人） | 运营 | 审核（兼职/实习） | 只读（领导、外部） |
| `admin.view` | ✓ | ✓ | ✓ | ✓ |
| `content.write` | ✓ | ✓ | ✗ | ✗ |
| `feedback.write` | ✓ | ✓ | ✓ | ✗ |
| `ai.operate` | ✓ | ✓ | ✗ | ✗ |
| `ai.secrets` | ✓ | ✗ | ✗ | ✗ |
| `admin.manage` | ✓ | ✗ | ✗ | ✗ |
| `audit.read` | ✓ | ✗ | ✗ | ✗ |

三条取舍说明：

- **`ai.secrets` 与 `admin.manage` 只给 owner**。一个管钱（模型额度），一个管权（谁能进来），分开授予没有实际场景，都收在最高档。
- **`editor` 不给 `audit.read`**。审计里有他人的登录行为与权限变更记录，属于管理信息而非运营信息。
- **`reviewer` 保留 `admin.view`**，因为它需要看到反馈来源页与统计，但不给任何写内容的能力。

### 3.3 页面 × 权限映射

| 后台 tab | 所需权限 | owner | editor | reviewer | viewer | 无权限时的表现 |
| --- | --- | :-: | :-: | :-: | :-: | --- |
| 概览 | `admin.view` | ✓ | ✓ | ✓ | ✓ | — |
| 信源健康 | `admin.view` | ✓ | ✓ | ✓ | ✓ | — |
| 用户 | `admin.manage` | ✓ | ✗ | ✗ | ✗ | 菜单不渲染 |
| 内容 | `content.write` | ✓ | ✓ | ✗ | ✗ | 菜单不渲染 |
| AI 运营 | `ai.operate` | ✓ | ✓ | ✗ | ✗ | 菜单不渲染 |
| AI 接入 | `ai.secrets` | ✓ | ✗ | ✗ | ✗ | 菜单不渲染 |
| 反馈 | `feedback.write` | ✓ | ✓ | ✓ | ✗ | 菜单不渲染 |
| 审计 | `audit.read` | ✓ | ✗ | ✗ | ✗ | 菜单不渲染 |
| **管理员**（新增） | `admin.manage` | ✓ | ✗ | ✗ | ✗ | 菜单不渲染 |

要点：**菜单不渲染只是体验，真正的门在接口**。所以下面的接口映射才是安全边界。

### 3.4 接口 × 权限映射

| 接口 | 方法 | 所需权限 | 备注 |
| --- | --- | --- | --- |
| `/api/admin/sources-health` | GET | `admin.view` | 只读聚合 |
| `/api/admin/ai-usage` | GET | `ai.operate` | 调用量与 token |
| `/api/admin/ai-models/test` | POST | `ai.secrets` | 会真实调用上游，**必须单独收紧限流** |
| `/api/admin/api-keys` | GET/POST/DELETE | `admin.manage` | 建议整体下线（见 D7） |
| 新增 `/api/admin/invites` | GET/POST/DELETE | `admin.manage` | 邀请管理 |
| 新增 `/api/admin/admins` | GET | `admin.manage` | 管理员列表 |
| 新增 `/api/admin/audit` | GET | `audit.read` | 审计筛选 |
| 其余 RPC 直连（如 `admin_set_role`） | — | 函数内 `has_cap()` 再判 | 双保险 |

**为什么 RPC 也要在函数里判**：后台很多写操作是浏览器直接用登录 token 调云库 RPC 的，不经过我们的服务端路由。如果只在服务端判权限，绕过前端直接调 RPC 就跳过了检查。所以每个写函数的第一行必须是 `IF NOT public.has_cap('...') THEN RAISE EXCEPTION 'forbidden'; END IF;`。

### 3.5 建号：邀请码制

**流程**

1. owner 进后台「管理员」tab → 点「生成邀请」→ 选角色（owner/editor/reviewer/viewer）、填备注、选有效期（默认 7 天）。
2. 服务端生成一次性邀请码（10 位 base32，去掉易混字符 `0O1IL`），只在这一次响应里以明文返回，库里只存码的哈希与后 4 位提示。**这一步与密钥的处理方式一致**。
3. owner 把邀请码线下发给对方（微信/当面），不走邮件。
4. 对方先用自己的账号登录（任意注册方式），进入 `/account` 或 `/admin` 的「兑换邀请码」入口，输入该码。
5. `admin_redeem_invite(p_code)` 校验：码存在、未用、未撤销、未过期 → 把当前登录账号的 `role` 改成邀请里的角色，写 `used_at` / `used_by`，写审计 `admin_invite_redeemed`。
6. 兑换成功后该码立即失效；同一码不能被第二个账号使用。

**为什么不按邮箱自动兑换**：最初的设想是"owner 填邮箱，该邮箱注册时自动落角色"。但 `ensure_profile(p_name,p_email,p_phone)` 里的 `p_email` 是**客户端传上来的参数**，任何人都能把它填成别人被邀请的邮箱，从而直接拿到角色。云库这一层拿不到平台侧的可信邮箱，无法校验。所以邮箱只作为**备注字段**用于人工核对，真正的凭证是邀请码。

**表设计**

```sql
create table if not exists public.admin_invites (
  id           bigint generated by default as identity primary key,
  code_hash    text not null,                    -- sha256(code)，明文不落库
  code_hint    text not null,                    -- 后 4 位，供列表显示
  role         text not null check (role in ('owner','editor','reviewer','viewer')),
  email_hint   text,                             -- 仅备注，不参与校验
  note         text,
  created_by   text,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '7 days',
  used_at      timestamptz,
  used_by      text,
  revoked_at   timestamptz
);

create unique index if not exists admin_invites_hash_key
  on public.admin_invites (code_hash);

alter table public.admin_invites enable row level security;
revoke all on public.admin_invites from anon, authenticated;
-- 不授任何列：客户端只能经 SECURITY DEFINER 函数访问
```

### 3.6 登录与首登

| 环节 | 现状 | 方案 |
| --- | --- | --- |
| 登录方式 | 平台提供邮箱 / 手机 / 微信 / WorkBuddy 四种 | 不动 |
| 首登建档 | `ensure_profile()` 由前端在登录后调用 | 改造：去掉自动升超管，接邀请码兑换（不自动） |
| 登录日志 | 记 `login` / `signup` / `login_blocked`，不含 IP | 补 `ip`、`ua` |
| 停用账号登录 | 仍可登录并浏览公开内容，只是写操作被 `is_active_user()` 拦住 | 明确为设计意图：**可读不可写**。若需完全禁止，在 `ensure_profile` 里对 `status<>'active'` 直接 `RAISE EXCEPTION 'account_disabled'`，前端据此提示 |
| 首登强制改密 | 平台不支持 | 无法做，登记为已知限制 |
| 二次验证 | 平台不支持 | 见 3.10，P2 自建 TOTP |

**关于暂停用后仍能登录**：本项目的内容是公开的，禁读没有实际意义，反而会让被误停用的管理员无法自助查看状态。所以采用"可读不可写"，但要在登录响应里明确告知账号已被停用。

### 3.7 角色变更、停用与离职

| 动作 | 调用 | 保护规则 | 生效 |
| --- | --- | --- | --- |
| 提权 | `admin_set_role` | 需 `admin.manage`；不能把 `member` 直接提到 `owner`（需二次确认参数） | 下一请求 |
| 降级 | `admin_set_role` | 不能降自己；不能降掉最后一个 `owner` | 下一请求 |
| 停用 | `admin_set_status` | 不能停自己；不能停掉最后一个 `owner` | 下一请求 |
| 恢复 | `admin_set_status` | 同上 | 下一请求 |
| 离职处置 | 组合 | 停用 → 撤销其未用的邀请 → 若其是 `ai.secrets` 持有者，提示轮换 API Key | — |

**离职的标准操作（写进后台引导文案）**

1. 停用账号（不要删，审计要留人）。
2. 撤销该人名下所有未使用的邀请码。
3. 如果这个人知道过 AI 模型密钥，到「AI 接入」里重新填一次 Key（等于轮换），因为库里存的是明文，无法判断是否已被带走。
4. 如果这个人是唯一 owner，先把另一个人提成 owner 再停用自己。

### 3.8 高危操作保护

以下动作在界面上要求：弹窗二次确认 + **输入自己的登录邮箱**才放行。审计里额外记 `confirm_by`。

| 动作 | 为什么高危 |
| --- | --- |
| 删除 AI 模型 / 更换默认模型 | 会直接影响管线下一轮的取数行为 |
| 停用或降级另一个管理员 | 权限变更，可能造成锁死 |
| 撤销邀请码 | 会让对方无法入场 |
| 导出全量用户数据 | 一次性带走 PII |
| 下线 `api_keys` 中的密钥 | 外部调用方会中断 |

**不做"删除管理员"**。理由：管理员离职后删掉 `profiles` 行，`audit_logs.actor_id` 会变成悬挂引用，历史记录读不懂。一律停用，`actor_name` 也已经冗余存了，双重保障。

### 3.9 审计体系升级

**字段**

| 现有 | 新增 | 用途 |
| --- | --- | --- |
| `id` | | |
| `created_at` | | |
| `actor_id` | | |
| `actor_name` | | 冗余，账号删了也读得懂 |
| `actor_role` | | |
| `action` | | |
| `target_id` | | |
| `detail` (jsonb) | | |
| | `ip` text | 来源 IP，兼容 IPv6 |
| | `ua` text | 客户端标识，取前 200 字符 |
| | `request_id` text | 同一请求内多条记录串联 |
| | `before` jsonb | **只存发生变化的字段** |
| | `after` jsonb | 同上 |
| | `entity_name` text | 目标对象当时的名称快照 |
| | `severity` text | `low` / `high`，便于筛选 |

**三条硬约束**

1. **只允许 INSERT。** 客户端侧因"RLS 开启 + 零策略"已无法写改；再加数据库层：审计写入只用 `log_audit()` 这个 definer 函数，不给任何角色直接 INSERT 权限。
2. **`before`/`after` 只存变化字段。** 整行快照会把表撑爆，且排查时还要人工比 JSON。
3. **索引用在查询路径上。** 至少 `(actor_id, created_at desc)` 与 `(action, created_at desc)` 两组，否则"这个对象历史上被谁改过"会全表扫。

**必须记录的 action 清单**

| action | 触发点 | 记录内容 |
| --- | --- | --- |
| `signup` | 新建 profile | 初始角色 |
| `login` | 登录（8 小时内去重） | 无 |
| `login_blocked` | 停用账号登录 | status |
| `admin_invite_created` | 生成邀请 | role、有效期 |
| `admin_invite_redeemed` | 兑换邀请 | 邀请 id、新角色 |
| `admin_invite_revoked` | 撤销邀请 | 邀请 id |
| `admin_set_role` | 改角色 | before/after role |
| `admin_set_status` | 改状态 | before/after status |
| `admin_ai_model_created` / `_updated` / `_deleted` | AI 模型增删改 | 别名、供应商、模型名、密钥后 4 位（**不记明文**） |
| `admin_ai_control_set` | AI 开关 | purpose、before/after |
| `admin_feedback_status` | 反馈处置 | before/after status |
| `admin_api_key_created` / `_revoked` | 调用密钥 | 前缀、scopes |
| `recovery_claim_admin` | 锁死恢复 | 恢复前的在职管理员数 |
| `export_users` | 导出用户 | 条数 |

### 3.10 登录与接口安全

平台侧能力边界是明确的：WorkBuddy 云认证**不提供**改密码、禁用用户、MFA、绑定 Provider；终端用户列表只读。所以这几项只能在应用层补。

| 措施 | 做法 | 优先级 | 备注 |
| --- | --- | --- | --- |
| 后台接口限流 | 统一套 `checkRateLimit`，scope `admin`，默认 60 次/分钟/IP | P0 | 复用现成的 Upstash Redis 实现 |
| `ai-models/test` 单独收紧 | 5 次/分钟/IP + 每管理员每日 50 次 | P0 | 一次调用可能耗时 20 秒，成本最高 |
| 登录日志补 IP/UA | `ensure_profile` 加参数 | P1 | 前端从请求头取，服务端不落原始 UA 全串 |
| 异常登录告警 | 非 08:00–22:00 的管理员登录、连续 3 次 `login_blocked`，写一条 `feedback`（分类"安全"）给 owner | P2 | 复用现有反馈闭环，不另建通知系统 |
| TOTP 二次验证 | `profiles` 存 `totp_secret`、`totp_enabled`；进后台前要求输 6 位码；`/account` 提供绑定 QR | P2 | 平台不支持，需引入 `otplib`；只在 owner 上强制 |
| 环境白名单兜底 | 环境变量 `ADMIN_EMAIL_ALLOWLIST`，命中者即使库里角色被改坏也视为 owner | P2 | 见 3.11 |

**为什么限流排在角色改造之前**：角色改造只是"把人分档"，而现在的问题是"任何人都能无限次敲后台接口"。后者是当下的实际暴露面，前者是长期的秩序问题。

### 3.11 复核、应急与已知限制

**季度复核**

后台「管理员」tab 显示每个管理员的：当前角色、状态、上次登录时间、上次操作时间、是否已开二次验证。规则：

- 超过 90 天无操作 → 行标黄，提示"建议复核"。
- 超过 180 天无操作 → 标红，提示"建议停用"。
- 每次复核后，owner 点一次「标记已复核」，写一条审计（这条记录本身就是合规证据）。

**临时授权**

`profiles` 增加 `role_expires_at timestamptz`。设置后，管线在每轮开始时把过期的非 owner 账号自动降级为 `member` 并写审计。适用场景：临时请人帮忙做一周审核。

**锁死恢复（三重）**

| 层级 | 手段 | 触发条件 |
| --- | --- | --- |
| 1 | 现有 `claim_admin_when_orphaned()` | 库里一个在职管理员都没有，任一已登录成员可申请；带 advisory lock 与审计 |
| 2 | 环境变量 `ADMIN_EMAIL_ALLOWLIST` | 命中白名单的登录者，服务端守卫直接视为 owner，不查库 |
| 3 | 云库 SQL 编辑器手工改 | 前两条都失效时（例如库被改坏），由 WorkBuddy 控制台执行 `update profiles set role='owner', status='active' where user_id='...'` |

第 2 层是这条方案里唯一"不依赖数据库角色"的路径，成本是一个环境变量，值得留。

**已知限制（无法在应用层解决，登记备查）**

| 限制 | 影响 | 缓解 |
| --- | --- | --- |
| 平台不支持改密码 | 密码泄露只能靠停用账号 | 停用 + 建议换登录方式（微信/手机） |
| 平台不支持 MFA | 账号安全依赖平台登录方式本身 | P2 自建 TOTP |
| 平台不支持会话吊销 | 已发出的 token 在有效期内仍可用 | 角色与状态不在 token 里，每次请求重读，实质影响很小 |
| 平台终端用户列表只读 | 无法在平台侧删用户 | 用 `profiles.status` 软停用 |
| 网关吞 404 | 外部监控无法区分 404/200 | 用 `/api/v1/status` 自建探针 |

### 3.12 数据模型变更（完整 DDL）

```sql
-- ① 角色扩为五值（含 member），加约束与到期时间
alter table public.profiles
  add column if not exists role_expires_at timestamptz,
  add column if not exists totp_secret text,
  add column if not exists totp_enabled boolean not null default false;

-- 先把历史 admin 迁成 owner
update public.profiles set role = 'owner' where role = 'admin';

alter table public.profiles
  drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('member','owner','editor','reviewer','viewer'));

-- ② 审计表补字段
alter table public.audit_logs
  add column if not exists ip text,
  add column if not exists ua text,
  add column if not exists request_id text,
  add column if not exists before jsonb,
  add column if not exists after jsonb,
  add column if not exists entity_name text,
  add column if not exists severity text not null default 'low';

create index if not exists audit_logs_actor_time
  on public.audit_logs (actor_id, created_at desc);
create index if not exists audit_logs_action_time
  on public.audit_logs (action, created_at desc);
create index if not exists audit_logs_target_time
  on public.audit_logs (target_id, created_at desc);

-- ③ 邀请表（见 3.5）
-- ④ 权限矩阵函数（由 scripts/gen-role-caps.ts 生成，勿手改）
```

### 3.13 函数改造（改前 / 改后）

**矩阵与判定函数**

```sql
-- 角色 → 权限位（单一真源，由 TS 生成）
create or replace function public.role_capabilities(p_role text)
returns text[] language sql immutable as $$
  select case p_role
    when 'owner'    then array['admin.view','content.write','feedback.write',
                              'ai.operate','ai.secrets','admin.manage','audit.read']
    when 'editor'   then array['admin.view','content.write','feedback.write','ai.operate']
    when 'reviewer' then array['admin.view','feedback.write']
    when 'viewer'   then array['admin.view']
    else array[]::text[]
  end;
$$;

-- 当前登录者是否具备某权限位
create or replace function public.has_cap(p_cap text)
returns boolean
language sql stable security definer set search_path = 'public' as $$
  select exists (
    select 1 from public.profiles p
     where p.user_id = public.current_uid()
       and p.status = 'active'
       and p_cap = any (public.role_capabilities(p.role))
  );
$$;

-- is_admin 语义升级：从"role='admin'"变成"具备进后台的权限位"
create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = 'public' as $$
  select public.has_cap('admin.view');
$$;
```

**`ensure_profile()` —— 修 D1**

改前（有害的那段）：

```sql
SELECT NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin') INTO v_first;
INSERT INTO public.profiles (user_id, display_name, email, phone, role, status)
VALUES (v_uid, ..., CASE WHEN v_first THEN 'admin' ELSE 'member' END, 'active')
RETURNING * INTO v_row;
```

改后：

```sql
DECLARE v_role text;
BEGIN
  ...
  -- 只有表完全为空时才 bootstrap，且必须是 owner（首建）
  IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN
    v_role := 'owner';
  ELSE
    v_role := 'member';          -- 一律 member；升权只能靠兑换邀请或 owner 授予
  END IF;

  INSERT INTO public.profiles (user_id, display_name, email, phone, role, status)
  VALUES (v_uid, COALESCE(p_name,''), COALESCE(p_email,''), COALESCE(p_phone,''), v_role, 'active')
  RETURNING * INTO v_row;

  PERFORM public.log_audit('signup', NULL,
    jsonb_build_object('role', v_role, 'bootstrap', (v_role = 'owner')));
  RETURN v_row;
END
```

这一步之后，"管理员归零 → 路人注册变超管"的路径被彻底切断。恢复只能走 3.11 的三重机制。

**`admin_redeem_invite()` —— 新增**

```sql
create or replace function public.admin_redeem_invite(p_code text)
returns text
language plpgsql security definer set search_path = 'public' as $$
DECLARE
  v_uid  text := public.current_uid();
  v_hash text := encode(digest(p_code, 'sha256'), 'hex');
  v_inv  public.admin_invites;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = v_uid) THEN
    RAISE EXCEPTION 'no_profile';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('admin_redeem_invite'));

  SELECT * INTO v_inv FROM public.admin_invites
   WHERE code_hash = v_hash AND used_at IS NULL
     AND revoked_at IS NULL AND expires_at > now()
   FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_code'; END IF;

  UPDATE public.profiles SET role = v_inv.role WHERE user_id = v_uid;
  UPDATE public.admin_invites
     SET used_at = now(), used_by = v_uid
   WHERE id = v_inv.id;

  PERFORM public.log_audit('admin_invite_redeemed', v_uid,
    jsonb_build_object('invite_id', v_inv.id, 'new_role', v_inv.role));
  RETURN v_inv.role;
END
$$;
```

需要 `pgcrypto` 扩展（用于 `digest`）。若不便开启，可用 `md5` 替代，安全性略低但对一次性邀请码够用。

**`admin_set_role()` / `admin_set_status()` —— 适配新角色**

```sql
-- 关键改动点
IF NOT public.has_cap('admin.manage') THEN RAISE EXCEPTION 'forbidden'; END IF;
IF p_role NOT IN ('member','owner','editor','reviewer','viewer') THEN
  RAISE EXCEPTION 'invalid role';
END IF;
IF p_user_id = public.current_uid() THEN RAISE EXCEPTION 'cannot change your own role'; END IF;
-- 保护最后一个 owner（不再只保护最后一个 admin）
IF p_role <> 'owner'
   AND EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_user_id AND role = 'owner')
   AND (SELECT count(*) FROM public.profiles WHERE role = 'owner' AND status = 'active') <= 1
THEN RAISE EXCEPTION 'cannot remove last owner'; END IF;

-- 写前后值
UPDATE public.profiles SET role = p_role, role_expires_at = p_expires_at
 WHERE user_id = p_user_id;
PERFORM public.log_audit('admin_set_role', p_user_id,
  jsonb_build_object('role', to_jsonb(p_role)),
  '{}'::jsonb,
  jsonb_build_object('before', v_before_role, 'after', p_role),
  'high');
```

**RLS 策略调整**

| 表 | 原策略 | 新策略 |
| --- | --- | --- |
| `profiles` | `user_id = current_uid() OR is_admin()` | `user_id = current_uid() OR has_cap('admin.manage')` |
| `ai_models` | `is_admin()` | `has_cap('ai.secrets')` |
| `ai_controls` | `true`（公开读） | 保持（管线脚本要读，且不含敏感信息） |
| `article_likes` / `article_views` | `is_admin()` | `has_cap('admin.view')` |

### 3.14 前端改造

**新增「管理员」tab**（`src/app/admin/page.tsx` 增一个 `Tab` 值）

| 区块 | 内容 |
| --- | --- |
| 管理员列表 | 头像首字母、显示名、邮箱、角色下拉、状态开关、上次登录、上次操作、复核标记 |
| 邀请管理 | 生成邀请（角色/备注/有效期）→ 显示一次性邀请码 + 复制按钮；未使用邀请列表（角色/提示/有效期/撤销） |
| 我的权限 | 列出当前账号的权限位，让人知道"我能做什么、不能做什么" |

**其他改造**

- `Tab` 类型扩为 `'overview' | 'sources' | 'users' | 'content' | 'ai' | 'models' | 'feedback' | 'audit' | 'admins'`。
- 菜单按 `capabilities` 过滤（数据来自服务端，不在前端硬算）。
- 所有写按钮二次确认；高危动作弹窗内加"输入你的登录邮箱"输入框。
- `/account` 增加「兑换邀请码」入口。
- 守卫返回值扩展：`{ ok: true; userId: string; role: AdminRole; capabilities: Capability[] }`，新增 `requireCapability(request, cap)`。

**新增文件**

| 文件 | 职责 |
| --- | --- |
| `src/lib/admin-permissions.ts` | 角色、权限位、矩阵、`can()`、`describeRole()` |
| `src/lib/admin-guard.ts`（改） | 返回 role 与 capabilities，新增 `requireCapability` |
| `src/lib/admin-rate-limit.ts` | 后台限流封装，区分 scope |
| `src/lib/admin-invites.ts` | 邀请的生成/列表/撤销/兑换（RPC 封装） |
| `src/app/api/admin/invites/route.ts` | 邀请管理接口 |
| `src/app/api/admin/admins/route.ts` | 管理员列表接口 |
| `src/app/api/admin/audit/route.ts` | 审计筛选接口 |
| `scripts/gen-role-caps.ts` | 从 TS 矩阵生成 SQL 迁移，保证两端一致 |

### 3.15 迁移与回滚

**迁移顺序（每一步都可单独回滚）**

| 步骤 | 内容 | 回滚方式 |
| --- | --- | --- |
| M1 | 备份：导出 `profiles`、`audit_logs` 全量 | — |
| M2 | `profiles` 加列、`admin` → `owner`、加 CHECK | 反向 UPDATE + drop constraint |
| M3 | `audit_logs` 加列与索引 | drop column |
| M4 | 建 `admin_invites` 表 | drop table |
| M5 | 建 `role_capabilities` / `has_cap` / 新 `is_admin` | 恢复旧 `is_admin` 定义（旧定义留在迁移文件注释里） |
| M6 | 改 `ensure_profile`（去自动升超管） | 恢复旧函数体 |
| M7 | 改 `admin_set_role` / `admin_set_status` | 同上 |
| M8 | 调整 4 条 RLS 策略 | 恢复旧表达式 |
| M9 | 部署前端（菜单过滤、新 tab、守卫扩展） | 回滚到上一版本发布 |

**关键回滚预案**：M5 把 `is_admin()` 语义从"role='admin'"改成"has_cap('admin.view')"后，如果 `role_capabilities` 生成有误，全站会立即失去管理员。所以 M5 与前端发布**必须分开做**，且 M5 完成后立刻用 SQL 验证：

```sql
select role, public.role_capabilities(role) from
  (values ('owner'),('editor'),('reviewer'),('viewer'),('member')) t(role);
-- 期望：owner 7 项、editor 4 项、reviewer 2 项、viewer 1 项、member 空数组
```

---
## 四、全站功能更新方案

### 4.1 总表

| # | 模块 | 现有做法 | 业界现成思路 | 结论 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| 1 | 抓取调度 | Actions `schedule` + 30 轮长挂 + 自触发链 | 外部准点定时器打 `workflow_dispatch`，单次短任务 | 改 | P0 |
| 2 | 正文抽取 | 双层选择器 + 质量闸 + 工具条过滤 | Readability 家族 | 基本够，小补 | P2 |
| 3 | 去重聚类 | 标题 bigram Jaccard 0.4 + union-find | 重叠系数、≥2 源成簇、参数组 | 改 | P1 |
| 4 | AI 评分 | 启发式预筛 + 单次 LLM 打分 | 同标准独立跑两次、两次之和过阈 | 改 | P1 |
| 5 | 防编造 | 提示词约束 | 实体白名单对齐 + 抽检回指原文 | 加 | P1 |
| 6 | 报告出刊 | `report-if-due` + 整份重生成 | 批次号 manifest、来源分级、失败分类 | 改 | P1 |
| 7 | AI 接入 | 供应商 + 密钥 + 测试连接 | 主备降级 + 预算断路器 | 加 | P1 |
| 8 | 信源健康 | 连续失败计数 + 后台展示 | 阈值自动暂停 + 失败原因分桶 + 退避 | 加 | P1 |
| 9 | 用户端 | 登录/收藏/阅读/反馈 | — | 保持 | — |
| 10 | 后台权限 | 两角色 + 守卫 | 角色 + 权限位 + 邀请制 | 改 | P0 |
| 11 | 观测 | 部分指标 | 结构化事故日志 + 探针 | 补 | P2 |

### 4.2 抓取与调度

**现状**

`fast-fetch.yml` 由 `cron: 23 */6 * * *` 每 6 小时播种，一次 job 内循环多轮（约 600 秒/轮），跑完用 `PIPELINE_PAT` 调 `workflow_dispatch` 触发下一次，形成自触发链；未配 PAT 时退化为"每 6 小时一次"。`timeout-minutes: 350`。

**问题的性质**

GitHub Actions 的 `schedule` 是"尽力而为"的排队调度，不是准点调度。社区 2026 年的实测记录一致：

- 常见延迟 1.5–4.5 小时；低活跃仓库的每小时任务实际每天只跑 4–8 次；
- 丢跑**不留记录、不补跑**；
- 失败重试只能靠重新排队。

所以现在的"30 轮长挂 + 自触发链"是在跟调度器的性质对抗：能缓解延迟，但换来的是长时间占用额度、任一环断裂就带走整条链、日志被拉平成几百行难以定位问题。

**业界通行解法**

把"触发"和"执行"拆开：

- 执行仍留在 Actions，但只暴露 `workflow_dispatch`；
- 触发交给一个准点的外部定时器，去 ping dispatch 接口。

可选触发源对比：

| 方案 | 准点性 | 成本 | 前置条件 | 适合度 |
| --- | --- | --- | --- | --- |
| cron-job.org | 较准（分钟级） | 免费 | 注册一个账号 | **推荐**，最省事 |
| Cloudflare Worker Cron | 较准 | 免费额度足够 | Cloudflare 账号 + 一个 Worker | 想统一在 Cloudflare 也可 |
| 本机 crontab / launchd | 取决于机器是否常开 | 0 | 机器常开不睡眠 | 手边有常开机器时最直接 |
| 自建 VPS | 较准 | 有服务器成本 | 一台机器 | 不必 |

**改造方案**

1. `fast-fetch.yml` 去掉 `schedule`，只留 `workflow_dispatch`；单次只跑 **1 轮**（不再循环）。
2. 新增 `scheduler-call.md` 记录外部定时器配置；触发地址：
   `POST https://api.github.com/repos/<owner>/<repo>/actions/workflows/fast-fetch.yml/dispatches`，body `{"ref":"main"}`，头带 PAT。
3. 保留 `fetch.yml` 作为每日一次的全量兜底（`0 18 * * *`）。
4. 自触发链保留但改成**兜底角色**：只有当上一轮发现"距上次成功超过 30 分钟"时才 dispatch 下一次，避免正常情况下的链式占用。
5. 加"上次成功时间"检查：`pipeline_runs` 已有记录，新增一个 `shouldCatchUp()`，错过窗口能补跑（这是所有定时方案共同的坑——社区总结的四条共性里，"错过不补跑"排在第一位）。

**验收标准**

- 连续 24 小时内，相邻两轮抓取的时间间隔中位数 ≤ 12 分钟，最大值 ≤ 25 分钟。
- 观察 72 小时，Actions 额度消耗较现状下降 ≥ 50%。
- 故意让外部定时器停 2 小时后恢复，能自动补跑缺失的轮次（`pipeline_runs` 里能看到补跑记录）。

**涉及文件**：`.github/workflows/fast-fetch.yml`、`src/scripts/run-pipeline.ts`、`src/lib/pipeline-status.ts`。

### 4.3 采集与正文抽取

**现状**

`extract-content.ts` 走"选择器候选 + 去噪 + 质量闸"三层：先按站点特征挑正文容器，再 `stripLeadingNoise` 剥掉导航、面包屑、工具条（最近补了政府站的"简体/繁体/无障碍/长者模式"），最后 `qualityGate` 要求正文 >100 字符，否则判失败。图片统一重写成 `/api/img-proxy?u=<base64url>`。

这套已经覆盖了绝大多数问题，且比直接套 Readability 更可控（Readability 在政府站、微信公众号这两个极端上都表现不稳）。

**建议补两点**

1. **正文过短进人工队列**：现在 `qualityGate` 失败就直接丢弃，看不出"是站改版了还是本来就没有正文"。建议把失败原因（`selector_miss` / `too_short` / `fetch_error` / `encoding_error`）写进 `articles.content_quality` 旁边的一个 `extract_error` 字段，后台「信源健康」页按信源聚合展示。"连续失败达到阈值暂停该源"（见 4.8）需要这个字段。
2. **图片代理加入超时与兜底**：`img-proxy` 目前直接透传，遇到对方站响应极慢时会拖住页面渲染。加 8 秒超时，超时返回一张内置的占位图。

**验收标准**：抽样 50 篇近期文章，正文完整率 ≥ 95%；`extract_error` 分布合理且后台可见。

**涉及文件**：`src/lib/extract-content.ts`、`src/app/api/img-proxy/route.ts`。

### 4.4 去重与事件聚类

**现状**

`src/scripts/cluster-events.ts`：标题做字符二元组 bigram，算 Jaccard 相似度，阈值 **0.4**，用并查集（union-find）合并，回溯窗口 **14 天**。

`src/lib/cluster-events.ts` 是另一套（OpenAI `text-embedding-3-small` 向量 + 余弦相似度），**从未被调用**，且项目只配了 DeepSeek（无向量接口）。一旦被误接，它内部 `catch` 后返回 `[]`，等于静默失效。

**业界现成思路（NewsBlur 的实现细节最值得抄）**

| 要点 | 他们的做法 | 我们的差距 |
| --- | --- | --- |
| 相似度度量 | 用**重叠系数**（交集 ÷ 两个词集较小者），不用 Jaccard | 我们用 Jaccard |
| 为什么 | 聚合类信源标题常比原发媒体长 2–3 倍，Jaccard 分母是并集，会被长标题独有词稀释，把"同一件事"判成不相似 | 同类问题存在（我们有"XX 快讯"类源） |
| 成簇条件 | 必须来自 **≥2 个不同信源** | 无此约束，同一媒体连发两条会被误合 |
| 回溯窗口 | 120 小时 | 14 天（偏长，易把小事件的早期报道卷进来） |
| 结果缓存 | 14 天 TTL | 无 |
| 单簇上限 | 10 条 | 无 |
| 去重前处理 | 跳过同 GUID 副本、同源分支不互相成簇 | 无 |

**改造方案**

1. 把 `titleSimilarity` 从 Jaccard 改为**重叠系数**，并同时保留 Jaccard 作为一个诊断指标（写进日志，不改判定）。
2. `title-similarity.ts` 增加 `titleOverlap(left, right)`，保留旧函数以兼容既有测试。
3. 聚类脚本加三条约束：① 簇内 `source_id` 去重后必须 ≥2；② 单簇上限 10 条（超出则按分数取前 10，其余标为同事件但独立展示）；③ 回溯窗口收到 120 小时。
4. 删除 `src/lib/cluster-events.ts`，同时在 `docs/` 里留一条说明"若将来要做语义聚类，参考 EventTwin（中文同事件判定，AUROC 0.983）"，避免以后有人重新踩。
5. 阈值：改度量方式后阈值需要重标。用现有历史数据跑一次对比（同一批文章，Jaccard 0.4 ↔ 重叠系数约 0.55–0.6），以人工抽查 100 对为基准定阈值。

**验收标准**

- 人工标注 100 对标题（同事件 50 对、不同事件 50 对），新度量的 F1 ≥ 旧度量。
- "同一信源连发两条相似标题"的场景不再合簇（构造 10 个用例验证）。
- 死代码文件已删，`npx tsc --noEmit` 干净。

**涉及文件**：`src/lib/title-similarity.ts`、`src/scripts/cluster-events.ts`、删除 `src/lib/cluster-events.ts`、新增 `tests/title-overlap.test.ts`。

### 4.5 AI 评分与预筛

**现状**

两段式：`pre-filter.ts` 用确定性规则（关键词、地域、行业词表）先筛一遍，`llm-score.ts` 再对通过的条目调大模型打分。评分维度存在 `score_dimensions`，`scoring_method` 记录是 `rule` 还是 `llm`。

**业界现成思路**

AIHOT 那套流水线与我们的结构几乎同构（采集 → 去重 → 预筛 → 打分 → 写稿 → 聚类 → 热度 → 出刊），其中两条设计可直接借：

1. **同一份评分标准独立跑两次，两次分数之和过阈才入选**（例：78 + 72 ≥ 2 × 60）。单次 LLM 打分方差大，双次能把"偶尔打了个高分/低分"压下去。成本只多一倍，而预筛后的条目量已经不大。
2. **评分标准与阈值都写在文件里**，改"什么算重要"是改一个常量，不是改代码逻辑。我们目前散在 `relevance.ts`、`heuristic-score.ts`、`score-tier.ts` 三处，建议收拢成一个 `scoring-rubric.ts` 导出常量与提示词。

**改造方案**

1. 新增 `scorePass`（第一轮）与 `scorePassVerify`（第二轮）两次调用，取两次分数；`final = round((a + b) / 2)`，并额外记录 `score_gap = |a - b|`。
2. 入选规则：`a >= T && b >= T`（两轮都过），而不是"平均分过"。两轮分歧大（`score_gap > 25`）的条目进"待人工"队列，不直接入选。
3. 提示词与阈值集中到 `src/lib/scoring-rubric.ts`。
4. 每次调用都写 `ai_calls`（依赖 D8 的迁移先执行），带 `purpose='score'`、`model`、`tokens_in/out`、`latency_ms`、`score`。

**验收标准**

- 同一批 200 篇，两轮打分的一致率（`score_gap <= 10`）≥ 70%。
- 入选条目的平均分较现状不低于，且分布更集中（标准差下降）。
- `ai_calls` 里能按 `purpose` 汇总出各环节的 token 消耗。

**涉及文件**：`src/scripts/llm-score.ts`、新增 `src/lib/scoring-rubric.ts`、`src/lib/ai-accounting.ts`。

### 4.6 写稿与防编造

**现状**

摘要与推荐理由由 LLM 生成，靠提示词约束"不许编造"。没有机器可验证的护栏。

**业界现成思路**

1. **实体白名单护栏**（AIHOT）：把本轮抓到的所有实体（公司名、机构名、人名、产品名）列成白名单，写稿输出里出现的实体必须在白名单内，否则重写一次；第二次仍不合规则降级为直接截取原文首段，不用模型输出。
2. **抽检回指原文**：发布前随机抽 1 条事实（通常是数字或引语），回原文核对是否支持。这是"人工核查流程"的自动化版本，成本低但能抓到系统性错误。
3. **来源分级**：A 级（官方公告、监管机构、公司自己发布）、B 级（权威媒体）、C 级（社交转述）。关键事实至少要有 1 个 A 级来源；只有 C 级的进"待核实"区，不写成确定事实。

**改造方案**

1. 新增 `src/lib/entity-guard.ts`：从本轮抓取文本里抽实体（先用简单规则：书名号《》、引号内的机构名、已知行业词表 + 正则），生成白名单；校验 LLM 输出。
2. 摘要生成后跑一次白名单校验，不过则重写一次（带"只能用这些实体"的强提示），仍不过则降级为原文首段截取，并在 `articles.ai_reason` 末尾标注 `[已降级]`。
3. `sources` 表加 `source_level text default 'B' check (source_level in ('A','B','C'))`，报告页按级别打标签。
4. 报告生成时，若某条目只有 C 级来源，段落前加"（待核实）"标记。

**验收标准**

- 抽取 30 篇近期 AI 生成摘要，实体越界率（出现白名单外公司名）为 0。
- 至少有 1 篇能触发降级路径（构造用例）。
- 报告里能看到来源级别标签。

**涉及文件**：新增 `src/lib/entity-guard.ts`、`src/scripts/generate-reports.ts`、`supabase/migrations/*_source_level.sql`。

### 4.7 报告生成与出刊

**现状**

`report-if-due.ts` 已并入 `run-pipeline.ts` 的实时轮次，按北京时间判断是否到点（日报 18:00、周报周日 18:00、月报月末 18:00），到点即生成。重生成是**整份覆盖**。

**业界现成思路**

| 要点 | 做法 |
| --- | --- |
| 批次号 | 每次生成带批次号；重新生成不覆盖旧批次，manifest 里记录"当前选用哪一批"。出问题时只替换单条，避免整份报告的引用一起漂移 |
| 失败状态分类 | 抓取超时 / 正文为空 / 编码异常 / 引用不完整 / 模型输出超长，分别记录、分别设重试策略 |
| 产物说明 | 报告末尾列出"已处理 / 待核实 / 失败"三个数，让读者知道覆盖范围 |
| 人工退出通道 | 编辑可把单条标为"跳过 / 待核实 / 需重写"，流水线据此停止该条的自动发布路径，并记录退出原因供下次复用 |
| 提示词版本化 | 提示词规定输出字段、禁止臆测、引用格式、长度上限；模板变更需过固定样本 |

**改造方案**

1. `daily_reports` / `weekly_reports` / `monthly_reports` 各加 `batch_no text`、`manifest jsonb`（记录条目数、失败数、待核实数、模型版本、提示词版本）。
2. 生成逻辑改为"写新批次 + 更新 `is_current` 指针"，`is_current` 唯一约束保证每期只有一份当前批次。
3. 报告页底部展示三个数：已处理 / 待核实 / 失败。
4. 后台「内容」tab 增加"批次管理"：查看历史批次、回滚到某批次、删除某批次。
5. 提示词集中到 `src/lib/report-prompt.ts` 并带 `prompt_version` 常量，写入 manifest。

**验收标准**

- 同一日重生成两次，库里存在两个批次，前端只显示 `is_current` 的那个。
- 可回滚到上一批次且前端立即生效。
- 报告页底部三个数与 `manifest` 一致。

**涉及文件**：`src/scripts/generate-reports.ts`、`src/scripts/report-if-due.ts`、`src/lib/report-shape.ts`、`src/app/report/**`、`src/app/admin/page.tsx`。

**顺带修 D6**：`monthly-report.yml` 里 `date -u -d "..."` 在 Ubuntu 上不支持相对描述，且 `%-m` 少了 `+`。现在靠 `report-if-due` 绕开，但工作流本身仍会失败，应改成显式计算或干脆只留 `workflow_dispatch`（出刊已由管线负责）。

### 4.8 AI 接入与预算治理

**现状**

`ai_models` 表 + 5 个函数 + 后台「AI 接入」面板（供应商预设、`base_url`、API Key、模型名、别名），支持服务端代发测试连接。管线每轮读 `active_ai_model_public()`（不含密钥）决定用哪个模型。密钥明文只在云库，客户端拿不到。

**缺什么**

1. **预算断路器**。AIHOT 文档里那句提醒很直白："curation passes are LLM calls on your key, so set the budget breaker"——每一轮筛选都在花你的钱。现在没有任何上限。
2. **主备降级**。默认模型挂了（上游 5xx 或密钥被停），管线会一路失败，没有"换一个能用的继续跑"。
3. **密钥轮换的痕迹**。换了 Key 之后，`updated_at` 会变，但库里看不到"谁在何时换的、换成了尾号多少"——这要落进审计。

**改造方案**

1. `ai_models` 加 `is_backup boolean`，允许配一个备份模型；`active_ai_model_public()` 改为返回"默认 + 备份"两行，管线优先用默认，失败一次后切备份并在 `pipeline_runs` 记 `ai_fallback=true`。
2. 新增 `ai_budget` 表（或复用 `ai_controls`）：`daily_token_limit`、`daily_cost_limit`、`monthly_cost_limit`。管线每轮开始前查当日累计用量（来自 `ai_calls`），超限则**关闭 LLM 环节**、回落到纯启发式，并在后台亮红灯、写一条审计。
3. `admin_create_ai_model` / `admin_set_ai_model` / `admin_delete_ai_model` 补审计（记别名、供应商、模型名、密钥后 4 位，**不记明文**）。

**验收标准**

- 把日限额调到极小（如 1000 token），跑一轮后 LLM 环节自动停、报告仍能出（降级为启发式），后台亮红灯。
- 故意把默认模型的 `base_url` 改成错的，跑一轮后自动切到备份，`pipeline_runs.ai_fallback = true`。
- 审计里能看到模型增删改记录，且不含明文密钥。

**涉及文件**：`src/lib/ai-models-config.ts`、`src/lib/ai-accounting.ts`、`src/scripts/run-pipeline.ts`、`src/app/admin/page.tsx`、云库迁移。

### 4.9 信源健康与运维

**现状**

`sources` 表已有 `last_fetch_status`、`last_fetch_new_article_count`、`consecutive_failures`、`last_fetched_at`。新建的 `/api/admin/sources-health` 聚合出"在采 / 正常 / 失败 / 超 2 小时未抓"四个数，后台有独立 tab。

**缺什么**

1. **自动暂停**：连续失败达到阈值（建议 5 次）应自动 `active=false`，而不是永远重试。重试失败会把错误内容放大。
2. **失败原因分桶**：现在只有"失败"，看不出是 DNS 挂了、反爬了、还是选择器失效了。
3. **恢复机制**：自动暂停后要能半自动恢复（连续 N 次探测成功后自动启用，或人工点"重试"）。
4. **33 个信源 inactive**：长期不采，没有原因记录。

**改造方案**

1. `sources` 加 `last_error_code text`（`dns` / `timeout` / `403` / `selector_miss` / `empty` / `parse_error`）、`paused_at timestamptz`、`paused_reason text`。
2. 抓取脚本：`consecutive_failures >= 5` → 自动 `active=false`、`paused_reason='连续失败自动暂停'`，写审计。
3. 后台「信源健康」页：失败源右侧加"查看原因 / 立即重试 / 恢复"三个动作。
4. 每月一次 `score-sentinel.yml` 顺带跑"暂停源探测"：对 paused 源发一次 HEAD/GET，连续 2 次成功则提示可恢复（不自动恢复，避免抖动）。
5. 逐个排查 33 个 inactive 源，填 `paused_reason`：站已关停 / 改版 / 反爬 / 不再相关。

**验收标准**

- 构造一个必定失败的源（错误域名），跑 5 轮后自动停用且原因可见。
- 手动"立即重试"成功后 `consecutive_failures` 归零。
- 33 个 inactive 源全部有 `paused_reason`。

**涉及文件**：`src/scripts/fetch-sources.ts`、`src/app/api/admin/sources-health/route.ts`、`src/app/admin/page.tsx`、`supabase/migrations/*_source_pause.sql`。

### 4.10 用户端与反馈

**现状**

登录（邮箱/手机/微信/WorkBuddy）、收藏、阅读记录、反馈提交（可匿名）、账号自助（改资料、注销）都已具备。反馈闭环走 `admin_feedbacks` / `admin_set_feedback_status`。

**建议**

1. **反馈分类做细**：现有 6 类（信源收录/分类评分/正文质量/话题聚类/日报周报/其他），增加"安全与账号"一类，承接 4.9 的异常登录告警。
2. **反馈页加"已处理"回执**：用户提交后能看到处理状态（现在只能管理员看）。不需要消息系统，加一个按 `page_url`/联系方式的凭证查询即可；或退一步，只在页面显示"你最近提交的 N 条反馈，状态：…"，用本地存储记住 id。
3. **注销账号的二次确认**：现有 `delete_my_account` 已挡最后一个管理员，建议再加"输入邮箱确认"，与本方案 3.8 的高危操作风格一致。

**验收标准**：新分类可选可统计；回执可见；注销需二次确认。

### 4.11 后台与权限

见第三部分，此处不重复。要点复述：四档角色 + 七个权限位、邀请码建号、接口与 RPC 双层鉴权、审计升级、后台限流、独立「管理员」tab。

### 4.12 观测与事故排查

**现状**

`pipeline_runs` 记录管线轮次；`ai_calls` 设计好了但未建表（D8）；后台有概览指标。日志靠 GitHub Actions 输出。

**建议**

1. **结构化事故日志**：管线每轮输出一段 JSON（而不是十几行自然语言），包含：轮次 id、各步骤耗时、抓取数/入库数/入选数、AI 调用次数与 token、失败源列表、是否降级。存到 `pipeline_runs.detail jsonb`，后台可读。
2. **自建探针**：网关吞 404（R6），外部监控不可靠。加一个 `/api/v1/status` 的轻量探针脚本（外部定时器顺带调用），记录首页、`/topics`、`/report` 三个页面的状态码与耗时到 `pipeline_runs`，异常时写一条反馈。
3. **后台首页加"今日健康"卡片**：最近一轮抓取时间、距今多久、AI 是否降级、报告是否出刊、失败源数。一眼能看出"今天是不是出问题了"。

**验收标准**：任意一轮的完整过程能从 `pipeline_runs.detail` 一处读完；首页卡片 5 秒内能判断健康状况。

---
## 五、实施计划

### 5.1 任务清单

编号规则：`T-批次-序号`。每项均列出依赖、涉及文件、验收标准与工作量估计。

**P0 批次（先把口子堵上）**

| 编号 | 任务 | 依赖 | 涉及文件 | 验收标准 | 估算 |
| --- | --- | --- | --- | --- | --- |
| T-P0-1 | 后台接口统一限流，`ai-models/test` 单独收紧 | — | `src/lib/admin-rate-limit.ts`（新）、4 个 admin 路由 | 60 次/分/IP；test 5 次/分且每日 50 次；超限返回 429 | 0.5 天 |
| T-P0-2 | 修 `ensure_profile` 自动升超管（D1） | — | 云库函数 | 库里已有 member 但无 owner 时，新注册落 `member` | 0.5 天 |
| T-P0-3 | 权限矩阵与判定函数落地（M2/M5） | T-P0-2 | `src/lib/admin-permissions.ts`（新）、`scripts/gen-role-caps.ts`（新）、云库函数 | `role_capabilities` 五角色输出符合 3.2；`has_cap` 可判 | 1 天 |
| T-P0-4 | 守卫按权限位鉴权 | T-P0-3 | `src/lib/admin-guard.ts`、4 个 admin 路由 | 各路由所需权限位与 3.4 一致；无权限返回 403 | 1 天 |
| T-P0-5 | 抓取调度改外部定时器 + 短任务 | — | `fast-fetch.yml`、`run-pipeline.ts`、`pipeline-status.ts` | 见 4.2 三条验收 | 1 天 |

**P1 批次（把管理做顺）**

| 编号 | 任务 | 依赖 | 涉及文件 | 验收标准 | 估算 |
| --- | --- | --- | --- | --- | --- |
| T-P1-1 | 邀请表 + 兑换函数（M4） | T-P0-3 | 云库迁移、`admin_redeem_invite` | 一次性、过期失效、不重复；审计可查 | 1 天 |
| T-P1-2 | 独立「管理员」tab | T-P1-1 | `src/app/admin/page.tsx`、`/api/admin/invites`、`/api/admin/admins` | 列表/邀请/改角色/停用/复核标记可用 | 2 天 |
| T-P1-3 | 审计表升级（M3）+ 筛选页 | — | 云库迁移、`/api/admin/audit`、`log_audit` 改造 | 记 IP/UA/请求号/前后值；可按操作人/动作/时间筛 | 1.5 天 |
| T-P1-4 | 高危操作二次确认（输邮箱） | T-P1-2 | `admin/page.tsx` | 5 个高危动作均需确认；审计记 `confirm_by` | 0.5 天 |
| T-P1-5 | 聚类改重叠系数 + 双源约束，删死代码 | — | `title-similarity.ts`、`cluster-events.ts`、删 `lib/cluster-events.ts` | 见 4.4 三条验收 | 1 天 |
| T-P1-6 | AI 双次打分 + 分值分歧进人工队列 | T-P0-3 之后的 `ai_calls` | `llm-score.ts`、`scoring-rubric.ts`（新） | 一致率 ≥70%；`ai_calls` 可按 purpose 汇总 | 1.5 天 |
| T-P1-7 | 实体白名单护栏 + 来源分级 | — | `entity-guard.ts`（新）、`generate-reports.ts`、迁移 | 越界率 0；报告有级别标签 | 1.5 天 |
| T-P1-8 | 报告批次号 + manifest + 回滚 | — | `generate-reports.ts`、`report-shape.ts`、报告页、后台 | 重生成留两批次；可回滚；三个数一致 | 2 天 |
| T-P1-9 | AI 预算断路器 + 主备降级 | `ai_calls` 表已建（D8） | `ai-models-config.ts`、`ai-accounting.ts`、`run-pipeline.ts` | 见 4.8 三条验收 | 1.5 天 |
| T-P1-10 | 信源自动暂停 + 失败分桶 + 恢复 | — | `fetch-sources.ts`、`sources-health` 路由、后台、迁移 | 见 4.9 三条验收 | 1.5 天 |
| T-P1-11 | `ai_calls` 迁移执行（D8，需你在 Supabase 手工跑） | — | `supabase/migrations/20261203_ai_calls.sql` | 后台不再提示"记账表还没建" | 0.1 天 |
| T-P1-12 | 下线 `api_keys` 后端残留（D7） | T-P0-4 | 云库函数与表、`/api/admin/api-keys` | 路由 410；函数 drop；表保留只读 | 0.5 天 |

**P2 批次（按需）**

| 编号 | 任务 | 说明 | 估算 |
| --- | --- | --- | --- |
| T-P2-1 | 正文过短失败原因分桶 | 见 4.3 | 1 天 |
| T-P2-2 | 图片代理超时兜底 | 见 4.3 | 0.5 天 |
| T-P2-3 | 异常登录告警（写反馈） | 见 3.10 | 1 天 |
| T-P2-4 | 季度复核提醒 | 见 3.11 | 0.5 天 |
| T-P2-5 | 临时授权自动到期 | 见 3.11 | 1 天 |
| T-P2-6 | TOTP 二次验证（平台不支持，需自建） | 引入 `otplib`，只在 owner 强制 | 2 天 |
| T-P2-7 | 环境白名单兜底 | 见 3.11 | 0.5 天 |
| T-P2-8 | 结构化事故日志 + 首页健康卡片 | 见 4.12 | 1.5 天 |
| T-P2-9 | 反馈回执、注销二次确认 | 见 4.10 | 1 天 |
| T-P2-10 | 修 `monthly-report.yml` 的 `date` bug（D6） | 改为只留 dispatch | 0.2 天 |

工作量合计：P0 约 4 天，P1 约 14.5 天，P2 约 9.2 天。这里的"天"是有效开发时间，不含等待部署与观察。

### 5.2 里程碑与依赖关系

```
M0 决策确认（3 个待决问题，见第八部分）
  |
  +-- P0-1 后台限流
  +-- P0-2 修 D1（去自动升超管） --> P0-3 权限矩阵 --> P0-4 守卫按权限位判
  +-- P0-5 调度改造（外部定时器 + 短任务）
  |
  v
P1-1 邀请码 --> P1-2 管理员 tab --> P1-4 高危操作二次确认
P1-3 审计升级 ------------------^
P1-5 聚类改重叠系数 ---------+
P1-6 AI 双次打分 -----------+--> P1-8 报告批次号
P1-7 实体白名单护栏 --------+
P1-11 ai_calls 迁移 --> P1-9 预算断路器 + 主备降级
P1-10 信源自动暂停 / 失败分桶
P1-12 下线 api_keys 残留
  |
  v
P2 批次（按需，10 项）
```

三条硬依赖要特别注意：

1. **P0-3 必须在 P0-4 之前**。守卫要按权限位判，得先有权限位。
2. **P1-11 必须在 P1-9 之前**。预算断路器要读 `ai_calls` 的累计用量。
3. **P1-8 依赖 P1-6 与 P1-7**。批次号里要记模型版本与提示词版本，两者先在。

### 5.3 每批验收清单

**P0 完成后应能回答"是"**

- [ ] 未登录访问 4 个 admin 接口，全部 401 且响应为 JSON
- [ ] `member` 角色访问 admin 接口，全部 403 「当前账号没有管理员权限」
- [ ] 把 `ai_models/test` 连打 10 次，第 6 次起返回 429
- [ ] 库里已有 1 个 `member`、0 个 `owner` 时，新账号注册后 `role='member'`
- [ ] `role_capabilities` 对五种角色的输出与 3.2 表格逐项一致
- [ ] 连续 24 小时抓取间隔中位数 ≤12 分钟
- [ ] `npx tsc --noEmit` 干净、`npm run build` 成功、现有测试全过

**P1 完成后应能回答"是"**

- [ ] 能生成一个邀请码，第二个账号用同一码兑换失败
- [ ] 邀请码过期后兑换失败
- [ ] 审计页能按"操作人 = 某人、动作 = 改角色"筛出记录，且能看到 before/after
- [ ] 删除 AI 模型时要求输入登录邮箱
- [ ] 同一信源连发两条相似标题不再合簇
- [ ] 同一日重生成日报，库里两个批次、前端显示当前批次、可回滚
- [ ] 日 token 限额调小后 LLM 环节自动停、报告仍能出
- [ ] 连续失败 5 次的源被自动停用且原因可见
- [ ] 后台不再提示"记账表还没建"

**P2 完成后应能回答"是"**

- [ ] 文章抽取失败时后台能看到原因分布
- [ ] 图片代理 8 秒超时返回占位图
- [ ] 非工作时间的管理员登录能在反馈列表看到告警
- [ ] 90 天未操作的管理员被标黄
- [ ] 临时授权到期自动降级
- [ ] owner 登录后台需输 6 位动态码

---

## 六、测试方案

### 6.1 分层

| 层 | 覆盖什么 | 手段 |
| --- | --- | --- |
| 纯函数单测 | 标题重叠系数、权限矩阵 `can()`、实体白名单校验、报告 manifest 组装、失败原因映射 | 现有 `tests/*.test.ts`（node 直跑，无框架），新增同类 |
| 数据库函数测试 | `has_cap` / `role_capabilities` / `admin_redeem_invite` / `admin_set_role` 的保护规则 | 云库 SQL 编辑器逐条执行断言；关键用例写进 `supabase/tests/*.sql` |
| 接口测试 | 鉴权与限流 | `scripts/smoke.mjs` 扩展：未登录/错角色/正确角色三态 × 各 admin 路由 |
| 端到端 | 后台 9 个 tab 在 4 种角色下的可见性与可操作性 | 手工检查表（4 角色 × 9 tab = 36 格） |
| 管线回归 | 一轮完整抓取到出刊 | `smoke.yml` 手动触发，检查 `pipeline_runs.detail` |

### 6.2 权限矩阵的 36 格检查表

后台 tab 与角色的组合共 4 × 9 格，必须逐格确认"菜单是否可见 + 直接访问时接口是否拒绝"。这张表是回归测试的固定项，每次改权限相关代码都要重跑。

| tab | owner | editor | reviewer | viewer |
| --- | --- | --- | --- | --- |
| 概览 | 可见可操作 | 可见可操作 | 可见可操作 | 可见只读 |
| 信源健康 | 可见可操作 | 可见可操作 | 可见只读 | 可见只读 |
| 用户 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 | 不可见，接口 403 |
| 内容 | 可见可操作 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 |
| AI 运营 | 可见可操作 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 |
| AI 接入 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 | 不可见，接口 403 |
| 反馈 | 可见可操作 | 可见可操作 | 可见可操作 | 不可见，接口 403 |
| 审计 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 | 不可见，接口 403 |
| 管理员 | 可见可操作 | 不可见，接口 403 | 不可见，接口 403 | 不可见，接口 403 |

### 6.3 安全用例（每条都要留执行记录）

| 编号 | 用例 | 期望 |
| --- | --- | --- |
| S1 | 伪造 `authorization: Bearer xxx` 调 admin 接口 | 401 |
| S2 | 用 `member` 的合法 token 调 `admin_set_role` | 函数抛 `forbidden` |
| S3 | 用 `editor` 的 token 直接调 `admin_ai_model_key` 取密钥 | 函数抛 `forbidden` |
| S4 | 用浏览器直连云库读 `ai_models` 的 `api_key` 列 | 列级 GRANT 拒绝（42501） |
| S5 | 用浏览器直连云库读 `audit_logs` | 无策略，返回空 |
| S6 | 同一邀请码兑换两次 | 第二次 `invalid_code` |
| S7 | 用过期邀请码兑换 | `invalid_code` |
| S8 | owner 把自己降级 | `cannot change your own role` |
| S9 | 把最后一个 owner 降级 | `cannot remove last owner` |
| S10 | 停用最后一个 owner | `cannot disable last owner`（需补这条保护） |
| S11 | 连打 `ai-models/test` 超限 | 429 |
| S12 | 在 `p_email` 里填别人邮箱注册 | 不影响角色（一律 `member`） |

> S10 提示：现有 `admin_set_status` 只挡到"最后一个 admin"，角色扩为五值后要改成挡"最后一个 owner"，这是改造时容易漏的一处。

---

## 七、风险登记册

| 编号 | 风险 | 触发条件 | 影响 | 应对 |
| --- | --- | --- | --- | --- |
| RK1 | 权限矩阵生成有误导致全员失权 | `role_capabilities` 写错或漏角色 | 后台无法进入 | M5 与前端发布分开做；发布前用 3.15 的 SQL 验证；保留环境白名单兜底 |
| RK2 | `admin` → `owner` 迁移漏行 | profiles 里有大写或空格 | 该账号失去权限 | 迁移前先 `select role, count(*) group by role` 核对；用 `lower(trim(role))` 兜底 |
| RK3 | 改成重叠系数后聚类显著变松 | 阈值未重标 | 大量不相关文章被合簇 | 上线前用 100 对人工标注做对比；阈值可配置，先灰度 |
| RK4 | 双次打分使 AI 成本翻倍 | 入选条目多 | 额度超支 | 与预算断路器同批上线；断路器阈值先设小 |
| RK5 | 外部定时器本身也不靠谱 | 免费服务限流或宕机 | 抓取停摆 | 同时配两个定时器（cron-job.org + Cloudflare Worker），幂等由 `pipeline_runs` 锁保证 |
| RK6 | 报告批次号改造打乱现有归档 | `is_current` 指针写错 | 前端显示旧报告 | 加唯一约束 + 迁移时把每期最新一批标为 current；发布前逐期核对 |
| RK7 | 审计表膨胀 | 登录日志高频 | 查询变慢 | `login` 类 8 小时去重（现有逻辑已如此）；按 `severity` 与时间归档 |
| RK8 | 邀请码通过聊天工具泄露 | 转发失控 | 陌生人获得后台权限 | 一次性 + 7 天过期 + 审计 + 可撤销；兑换后立即复核角色 |
| RK9 | 云库 SQL 编辑器的操作不可回滚 | 手工改表 | 数据错乱 | 每次改前 `select` 备份结果到本地文件；重大变更走迁移文件 |
| RK10 | 平台能力变化（如放宽 MFA） | 平台升级 | 方案冗余 | 3.10 的 TOTP 列先建但不启用，留出切换空间 |

---

## 八、需要拍板的决策

| 编号 | 问题 | 选项 | 我的建议 |
| --- | --- | --- | --- |
| Q1 | 管理员设几个人、什么角色 | 只要 owner / owner + 1 editor / 再加 reviewer | **先只要 owner**。有人要进来时再用邀请码开 |
| Q2 | 抓取触发源 | cron-job.org / Cloudflare Worker / 本机定时 | **cron-job.org**，零成本、配置两分钟；同时再配一个 Worker 做冗余 |
| Q3 | 预算断路器阈值 | 按 token 或按金额 | **每日 200 万 token 或 20 元**，先跑一周看实际消耗再调 |
| Q4 | `api_keys` 后端要不要留 | 全下线 / 保留 | **全下线**（D7）。现在没有已知调用方，留着就是攻击面 |
| Q5 | 聚类阈值重标的方式 | 人工 100 对 / 用历史数据自动比 | **人工 100 对**。聚类质量是主观判断，自动比只能验证"变松还是变紧"，验不了"变得对不对" |
| Q6 | 信源自动暂停的阈值 | 3 次 / 5 次 / 10 次 | **5 次**。3 次会因对方站临时抽风误停，10 次太迟 |
| Q7 | 33 个 inactive 信源怎么处理 | 逐个排查 / 直接删 | **先标注原因，不删**。删了以后想恢复要重新找 RSS 地址 |

---

## 附录 A：云库对象全量清单

**表（8）**：`profiles`、`audit_logs`、`feedback`、`article_likes`、`article_views`、`ai_controls`、`ai_models`、`api_keys`

**函数（20，含改造 4 个、新增 3 个）**

| 类型 | 函数名 |
| --- | --- |
| 身份判定 | `current_uid`、`is_active_user`、`is_admin`（改）、`has_cap`（新）、`role_capabilities`（新） |
| 账号 | `ensure_profile`（改）、`update_my_profile`、`delete_my_account`、`claim_admin_when_orphaned` |
| 管理员 | `admin_users`、`admin_users_page`、`admin_set_role`（改）、`admin_set_status`（改）、`admin_overview`、`admin_top_articles`、`admin_recent_activity` |
| 邀请 | `admin_redeem_invite`（新）、`admin_create_invite`（新）、`admin_list_invites`（新）、`admin_revoke_invite`（新） |
| 审计 | `log_audit`（改）、`admin_audit_logs`、`admin_audit_logs_v2`（新） |
| 反馈 | `admin_feedbacks`、`admin_set_feedback_status` |
| AI | `admin_set_ai_control`、`admin_create_ai_model`、`admin_set_ai_model`、`admin_delete_ai_model`、`admin_ai_model_key`、`active_ai_model_public` |
| 调用密钥 | `admin_api_keys`、`admin_create_api_key`、`admin_revoke_api_key`、`verify_api_key`（建议下线） |

**RLS 策略（10 条，改造 4 条）**

见 2.3 策略实测清单与 3.13 策略调整表。

## 附录 B：环境变量与密钥清单

| 变量 | 用在哪 | 敏感 | 备注 |
| --- | --- | :-: | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | 站点 + 脚本 | 否 | |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | 站点 | 否 | 仅用于公开读 |
| `SUPABASE_SERVICE_ROLE_KEY` | 脚本 | **是** | 绕过 RLS，只在 Actions 里用 |
| `LLM_API_KEY` | 脚本 | **是** | 管线用；后台切模型后仍走这个 |
| `LLM_API_URL` / `LLM_MODEL` / `LLM_PROVIDER` | 脚本 | 否 | 会被 `applyAiModelToEnv` 从云库覆盖 |
| `LLM_BASE_URL` | 脚本 | 否 | 兼容旧名 |
| `DEEPSEEK_API_KEY` | 脚本 | **是** | 直连 DeepSeek 的备用 |
| `OPENAI_API_KEY` | **仅死代码引用（D5）** | **是** | 建议确认后可删 |
| `CRON_SECRET` | `/api/cron/run-pipeline` | **是** | |
| `PIPELINE_PAT` | 自触发链 | **是** | 未配则退化为每 6 小时 |
| `UPSTASH_REDIS_REST_URL` / `_TOKEN` | 限流 | 是 | 后台限流复用 |
| `NEXT_PUBLIC_SITE_URL` / `_NAME` | 站点 | 否 | |
| `RELEVANCE_LLM_ENABLED` / `SCORE_MODE` / `SCORE_LIMIT` / `SCORE_CONCURRENCY` / `FORCE` / `FORCE_REPORT_REBUILD` / `RUN_SCRIPT` | 脚本行为开关 | 否 | |
| `ADMIN_EMAIL_ALLOWLIST`（新增） | 守卫兜底 | 是 | 逗号分隔，P2 |

**两处需要你确认的**：① `OPENAI_API_KEY` 是否还有实际用途（若没有，删掉 D5 的死代码后可一并撤销该密钥）；② `PIPELINE_PAT` 当前是否已配置（未配置则现在实际上是每 6 小时才抓一次）。

## 附录 C：参考来源

| 主题 | 来源要点 |
| --- | --- |
| 首管与权限判定 | Supabase 社区教程《管理員後台與角色權限：登入只是第一關》——第一个管理员只能由 SQL 编辑器手工写入；`user_metadata` 可被用户自己改，不能用来判权限 |
| 守卫分层 | 《Secure Admin Dashboards With Next.js + Supabase: The Patterns That Hold Up》——路由保护必要但不充分，真正的边界在数据层；默认拒绝、读写分开、变更走服务端 |
| `is_admin()` 与 RLS 递归 | 《How to Build an Admin Dashboard》（Next.js 16）——用 SECURITY DEFINER 打破策略递归；不"借身份"实现管理员读全表，改为显式策略；`proxy.ts` 只验登录不验角色 |
| RBAC 粒度 | 《管理端 RBAC：角色权限方案与实施记录》——权限点命名「模块:对象:动作」；角色膨胀的判定；逻辑删除优于物理删除 |
| 审计设计 | 《审计日志设计：字段、diff 与分区》《审计跟踪怎么设计才能"回放"一次操作》——before/after 只存变化字段、对象双标识（id + 名称快照）、只增不改、按 (操作者,时间) 与 (对象,id) 建索引 |
| 账号生命周期 | 阿里云《身份管理之进阶篇》——先禁用后删除、MFA、登录失败阻断、离职级联回收 |
| 调度可靠性 | 《四种定时任务怎么选：crontab、NAS、GitHub Actions、Cloudflare Cron》；开源项目 `solarhell/hot-search-crawler`（2026 实测延迟 1.5–4.5 小时）；`NowScott/EverydayTechNews`（2026-10 迁到 NAS 常驻调度） |
| 聚类算法 | NewsBlur Story Clustering 实现分析——重叠系数而非 Jaccard（聚合源标题长 2–3 倍）、`FUZZY_SIMILARITY_THRESHOLD=0.6`、`CLUSTER_LOOKBACK_HOURS=120`、要求 ≥2 个不同信源、单簇上限 10 |
| 编辑流水线 | AIHOT 开源框架教程——六段流水线、双次打分求和过阈、实体白名单护栏、预算断路器、人工修改不被机器覆盖 |
| 去重与增强 | Horizon 开源项目——七步流水线，语义去重与知识增强 |
| 报告质量 | 《AI 日报自动化：先把事实、时间和引用做成可检查的编辑流水线》——三层去重、失败状态分类、批次号 manifest、抽检回指原文、人工退出通道 |
| 来源分级 | 《如何自动生成每日 AI 简报》——A/B/C 分级、关键事实至少 1 个 A 级来源、按"重要性 × 可信度 × 新鲜度"排序 |
| 事实核查 | 《如何核查 AI 输出的事实：一套可规模化的验证工作流》——按风险分级核查、数字重算、引语加引号搜索、无法确认就删 |
