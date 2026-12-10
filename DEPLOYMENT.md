# Supply Chain Finance HOT - 后端完整部署指南

> ⚠️ 本文只覆盖**后端**（Supabase、数据管道、GitHub Actions）。
> 生产域名、托管拓扑（主站 = WorkBuddy 沙箱，Vercel 只是镜像）、站点掉线恢复流程
> 见 **HANDOVER.md 第十节**。别按本文去猜域名——2026-12-10 就是因为只盯着 Vercel，
> 主站挂了三天没人发现。

## 🎯 项目状态

✅ **已完成：**
1. 完整项目结构（Next.js 16 + TypeScript + Tailwind + Supabase）
2. 7张数据库表（sources/articles/events/daily/weekly/monthly/archives）
3. 静态 HTML 演示页面（日报/周报/月刊/往期，按你的月刊结构设计）
4. 核心脚本（fetch/score/generate/init）
5. GitHub Actions 配置（每小时采集 + 每日生成日报）

---

## 🚀 快速启动（3步）

### 第1步：创建 Supabase 项目

1. 访问 https://supabase.com
2. 点击 "New Project"
3. 填写：
   - **Name**: `factoring-hot`
   - **Database Password**: 生成强密码（**保存好！**）
   - **Region**: 选 `Northeast Asia (Tokyo)` 或 `Singapore`
4. 等待创建完成（约2分钟）

### 第2步：执行数据库 Schema

1. 进入 Supabase Dashboard → **SQL Editor**
2. 点击 "New Query"
3. 打开 `factoring-hot/supabase/schema.sql`
4. 复制全部内容，粘贴到 SQL Editor
5. 点击 **Run**
6. 确认7张表创建成功

### 第3步：获取 API 密钥

在 Supabase Dashboard 中：
1. 左侧菜单 → **Settings** → **API**
2. 复制：
   - `Project URL` → `https://xxx.supabase.co`
   - `anon public` key → `eyJhbG...`
   - `service_role` key → `eyJhbG...` ⚠️ 保密！

### 第4步：配置环境变量

创建 `factoring-hot/.env.local`：

```bash
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your_anon_key_here
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key_here
OPENAI_API_KEY=your_openai_api_key_here  # 可选
```

### 第5步：安装依赖并运行

```bash
cd factoring-hot
npm install
npm run init    # 导入信源数据
npm run dev      # 启动开发服务器
```

访问 http://localhost:3000

---

## 🔄 自动化流程

### GitHub Actions 定时任务

| 工作流 | 频率 | 职责 |
|---|---|---|
| `fast-fetch.yml` | 每 6 小时播种 + **单次连跑最多 30 轮 × 10 分钟（墙钟封顶 280 分钟）** | 增量抓取 → 预筛 → 正文 → 评分 → 状态校准；每 6 轮补一次事件聚类 |
| `fetch.yml` | 每天 18:00 UTC（次日 02:00 北京） | 全量深度补全（正文补齐 + 全量聚类） |
| `daily-report.yml` / `weekly-report.yml` / `monthly-report.yml` | 见文件 | 日报 / 周报 / 月刊 |
| `score-sentinel.yml` | 每周一 03:23 UTC | 评分链路哨兵 |
| `smoke.yml` | push / 手动 | 线上冒烟（`workflow_dispatch`，push 不会自动跑） |

#### ⚠️ 为什么不靠 cron 做 10 分钟级更新

2026-12-03 排查结论：**这个仓库的 GitHub schedule 延迟在 10 小时量级**。

- 周报哨兵配 `23 3 * * 1`（周一 03:23 UTC），2026-11-23 实际 **13:13** 才跑 —— 延迟 9h50m
- 月度任务配 28–31 号，实际每月 **1 号** 才跑
- `fast-fetch.yml` 配每 10 分钟（144 次/天），`pipeline_runs` 与 `gh run list` 双向印证实际只有 **1 次/天**

机制：延迟期间待跑位只保留一个，后续触发互相覆盖，于是高频 cron 被压成低频。
**调 cron 表达式没用，瓶颈不在表达式。**

所以改成「一次触发自己连着跑多轮」：`--loop 30 --interval 600 --max-minutes 280`，
更新频率不再取决于调度器是否准时，只看这一次有没有被叫醒。

`--max-minutes` 是墙钟封顶，不是可有可无的保险：单轮抓取偶发变慢会走
「立即下一轮」分支，光靠轮数封不住总时长；而 job 一旦撞上 `timeout-minutes`，
**剩下的步骤全部不执行**，自触发那步正好死在这里，链条就断在最需要它的地方。

两道保险：

1. **播种 cron**（`23 */6 * * *`）：每 6 小时叫醒一次。被延迟也会醒，只是晚点。
2. **自触发链**：循环结束 `if: always()` dispatch 下一次，间隔为零。
   需要仓库 secret `PIPELINE_PAT`（细粒度 token，权限 `Actions: Read and write`）。
   **`GITHUB_TOKEN` 不行**——GitHub 反递归限制禁止它触发新的 workflow 运行。

没配 `PIPELINE_PAT` 时链条那步自动跳过并打日志，只靠播种 cron：
覆盖时长从接近 24h 打对折到约 10h/天，但不会断，也不会报错。

#### 排查「没有实时更新」的正确顺序

别先怀疑抓取脚本，先确认管线到底跑没跑：

```sql
-- 1. 最近跑了没（一次触发 = 多行，trigger=realtime）
select id, started_at, finished_at, trigger, status, metrics
from pipeline_runs order by started_at desc limit 20;

-- 2. 跑成功但没内容 → 看预筛/评分是不是全灭
select status, count(*) from articles
where created_at > now() - interval '2 days' group by status;
```

```bash
# 3. GitHub 侧：schedule 是否被延迟（对比 cron 的应跑时间）
gh run list --workflow="fast-fetch.yml" --limit 20
```

`pipeline_runs.metrics.degraded_steps` 非空 = 数据进库了但模型没参与评分；
`status=failed` 且 `ai_disabled` 非空 = 后台把模型开关关掉了，属主动刹车，不是故障。

### 手动触发

```bash
# 采集文章
npm run fetch

# 评分
npm run score

# 实时模式跑两轮（验证环形任务用，间隔 240 秒）
npx tsx src/scripts/run-pipeline.ts --realtime --loop 2 --interval 240

# 生成周报
npm run report -- weekly 2026 27

# 生成月刊
npm run report -- monthly 2026 7
```

---

## 📊 数据库表说明

| 表名 | 用途 | 关键字段 |
|------|------|----------|
| `sources` | 信源管理 | type, category, priority, weight |
| `articles` | 文章存储 | score, score_dimensions, event_id |
| `events` | 事件聚类 | article_ids, importance_score |
| `daily_reports` | 日报 | sections (JSONB), total_articles |
| `weekly_reports` | 周报 | 五大板块 (JSONB) |
| `monthly_reports` | 月刊 | 五大板块 + 编委会 |
| `report_archives` | 归档 | pdf_url, markdown_url |
| `pipeline_runs` | 管线运行记录 | status, trigger, metrics.degraded |
| `ai_calls` | 模型调用记账（后台 AI 运营） | purpose, ok, latency_ms, total_tokens |

### 需要手工执行的迁移

`schema.sql` 只覆盖建站初期的表。之后新增的表都以 `supabase/migrations/*.sql` 增量发布，
**没有自动跑迁移的 CI**，必须手动在 Supabase Dashboard → SQL Editor 里执行：

| 迁移文件 | 作用 | 不执行的后果 |
|----------|------|--------------|
| `20261203_ai_calls.sql` | 建 `ai_calls` 表 + `ai_usage_daily` 视图 | 记账静默跳过（脚本不报错），后台「AI 运营」显示待初始化 |

执行后在后台 `/admin` → 「AI 运营」应能看到调用量、token 与失败明细。

### 云库变更（另一套库，别混）

登录、账号、点赞、审计在 **WorkBuddy 云库**，不在 Supabase。云库没有 CI 迁移通道，
变更记录放在 `supabase/cloud-migrations/`，通过云服务的数据库工具逐条执行：

| 文件 | 作用 | 不执行的后果 |
|------|------|--------------|
| `20261203_compliance_and_audit.sql` | 建 `audit_logs`、`is_active_user()`、`delete_my_account()`、`admin_audit_logs()`、`ai_controls` 与 `admin_set_ai_control()`，写入策略补停用校验 | 后台「审计」与「AI 开关」无数据；账号注销按钮报错；**「停用账号」只剥夺管理权限，被停用的人仍能点赞** |
| `20261204_feedback.sql` | `feedback` 补 `status` / `handled_at` / `admin_note` 三列，建 `admin_feedbacks()` 与 `admin_set_feedback_status()` | 后台「反馈」Tab 空表且改不了状态（函数不存在会直接报错） |
| `20261204_admin_recovery.sql` | 建 `claim_admin_when_orphaned()`：只有在职管理员为 0 时才允许当前登录账号自领管理员 | 锁死后台的恢复按钮点了报「函数不存在」，只能用下面的 SQL 手工救 |
| `20261204_admin_users_page.sql` | 建 `admin_users_page(p_limit, p_offset, p_search)`：服务端分页 + 搜索 + 总数 | 后台「用户」页空白（函数不存在），分页与搜索都不可用 |
| `20261204_api_keys.sql` | 建 `api_keys` 表与 `verify_api_key()` / `admin_api_keys()` / `admin_create_api_key()` / `admin_revoke_api_key()` | 后台「密钥」页读不到也签发不了；带 key 的请求一律失效 |

该文件是记录而非可整段执行的脚本——云库工具一次只接受一条语句。

### 如果后台进不去了

三道门禁（不能降级自己 / 不能停用自己 / 不能动最后一个管理员）已经在库里挡掉了手滑。
真出事的场景只剩「管理员账号本身登不进来」。两条恢复路径，按严重程度用：

1. **还能用另一个账号登录**：用那个账号打开 `/admin`，页面上有「检查并恢复管理员权限」，
   点在当前登录的账号上即可。只有在职管理员为 0 时才会生效，有管理员时点了也不改变任何东西。
2. **谁都登不进去**：在云服务的数据库工具里直接执行（`<user_id>` 从 `profiles` 里查）：
   ```sql
   UPDATE public.profiles SET role = 'admin', status = 'active' WHERE user_id = '<user_id>';
   ```

### AI 调用开关放在云库的理由

开关需要「面板一改、下一轮管线立刻生效」，所以不能放在要走人工迁移的内容库（Supabase）。
管线在 GitHub Actions 里直接用 publishableKey 读云库的 `ai_controls` 表（两个布尔值，公开只读不构成风险），
读不到时**一律按「开」处理**——宁可继续用 AI，也不能因为网络抖动把管线静默降级。

---

## 🚦 限流

三份独立预算，各记各的账。分开的原因很实在：读一篇带十几张图的文章，
不该把「查接口」的额度一起吃掉。

| 范围 | 覆盖路径 | 默认额度 | 环境变量 |
|------|----------|----------|----------|
| `api` | `/api/v1/*`、`/api/public/*` | 60 次/分钟/IP | `PUBLIC_API_RATE_LIMIT` |
| `feed` | `/feed/*`（含各栏目变体） | 120 次/分钟/IP | `PUBLIC_FEED_RATE_LIMIT` |
| `proxy` | `/api/img-proxy` | 240 次/分钟/IP | `PUBLIC_IMG_PROXY_RATE_LIMIT` |

额度夹在 10–600 之间；`0` 与空值一律当「没配」，回落到默认值。
响应的 `X-RateLimit-Limit` / `X-RateLimit-Scope` 直接说明当前额度，
`/api/v1/version` 里的 `rateLimit` 字段也是从同一处读的——不会出现「文档说 60、实际是 30」。

超限返回 429 + `Retry-After: 60` + `X-RateLimit-*`。**限流在查库之前**：
被拦的请求一次 Supabase 查询都不会发出去。

### 全局限流 vs 单实例兜底（重要）

配了 `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` 才是全局限流（跨实例、跨冷启动）。
没配时退回进程内计数：**serverless 下每个实例各记各的**，只挡得住「同一个实例被循环打」，
挡不住分布式刷。要真挡住分布式刷，得在边缘层做（Vercel Firewall / Cloudflare），
这不是应用代码能替代的。

Redis 读不到（没配/超时/报错）时按 fail-open 处理：限流变弱，而不是全站 503。

---

## 🔑 API Key

写接口原来只有一把 env `API_KEY`（万能钥匙：分不清谁在调、泄露了只能全区改环境变量）。
现在多了一层库里的密钥，两代并存：

| 场景 | 要不要 key | 额度 / 权限 |
|------|-----------|-------------|
| 读接口（`/api/v1/*`、`/api/public/*`、`/feed/*`） | 可选 | 不带：按 IP 60（feed 120）；带：按 key 单独计数，默认顶格 600 |
| 写接口（`/api/articles` POST、`/api/fetch`、`/api/report`、`/api/monthly`、微信导入） | 必须 | 需要 `write` 权限；`read` 权限的 key 会拿到 403 |
| env `API_KEY` | —— | 仍是主密钥，读写都放行。日志签发好正式 key 后可以从 Vercel 删掉 |

在后台「密钥」页签发：填用途、勾权限、可定额度。**明文只显示一次**，库里只存 sha256，
事后取不回来——丢了就吊销重签。列表里只看得到 `bhk_1a2b3c4d_••••••`。

调用方式两种都认：`Authorization: Bearer <key>` 或 `x-api-key: <key>`。

### 吊销与故障的方向（别改反了）

- 吊销**立即生效**：每次请求都真查一次密钥库，不做缓存。
- 读接口：密钥库查不通 → **退回匿名**（fail-open）。提额是加分项，不能因为抖动把所有人拦死。
- 写接口：密钥库查不通 → **503**（fail-closed）。无法确认身份时放行，等于写接口敞开。

---

## 🎨 前端页面

| 页面 | 路径 | 说明 |
|------|------|------|
| 日报 | `/` | 首页，展示当日文章 |
| 全部文章 | `/all` | 所有文章列表 |
| 日报详情 | `/report?date=2026-07-05` | 某日日报 |
| 往期 | `/archive` | 周报/月刊归档 |

---

## ⚙️ 配置说明

### 信源配置 (`config/sources.json`)

20个信源，分4类：
- **官方** (4个): 银保监会、人民银行、金融监管总局、工信部
- **协会** (6个): 商业保理专委会、北京保理协会、上海保理协会等
- **媒体** (6个): 贸易金融、供应链金融、中国保理等
- **智库** (4个): 德和衡研究院、上海金融法院、北大金融法等

### 评分规则 (`config/scoring.json`)

四维度评分（各0-25分，总分0-100）：
1. **政策敏感度** (policy): 监管政策、法规变化
2. **市场信号** (market): 市场趋势、商业模式
3. **风险预警** (risk): 行业风险、合规问题
4. **创新实践** (innovation): 新技术、新应用

---

## 🐛 常见问题

**Q: Supabase 连接失败？**
A: 检查 `.env.local` 中的 URL 和 KEY 是否正确

**Q: 文章采集失败？**
A: 部分网站有反爬，需要配置 proxy 或使用 wechat-article-fetch

**Q: 评分不准确？**
A: 设置 `OPENAI_API_KEY` 启用 LLM 评分

**Q: GitHub Actions 不运行？**
A: 需要在仓库 Settings → Secrets 中配置环境变量

---

## 📞 联系方式

- 技术负责人：Leo (沈龙龙)
- 邮箱：2012566363@qq.com
- 带教律师：田江涛 (18516208227)
