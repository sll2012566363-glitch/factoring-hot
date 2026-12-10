# 供应链金融 HOT — 项目交接文档

> 最后更新：2026-12-10  
> 线上地址（主站）：https://factoring-hot-news.app.workbuddy.host/?sharecode=TBE5HLSLE2  
> 镜像：https://factoring-hot.vercel.app （同一份代码，国内解析不稳，详见第十节）  
> GitHub：https://github.com/sll2012566363-glitch/factoring-hot  
> Supabase 项目名：baoli（region: ap-southeast-2）

---

## 一、项目概述

供应链金融 HOT 是一个面向中国供应链金融行业的资讯聚合平台。系统自动从 140 个信源定义中抓取（在采 110+）（政府监管机构、行业协会、金融媒体、智库、交易所）抓取文章，通过 AI 五维度评分系统打分，按话题聚类，并自动生成日报/周报/月刊。

**核心数据流：**
```
信源抓取 → 预过滤(关键词+LLM) → 正文补全 → LLM五维度评分 → 话题聚类 → 报告生成
```

---

## 二、技术栈

| 层 | 技术 |
|---|---|
| 前端框架 | Next.js 14 (App Router) + TypeScript |
| 样式 | Tailwind CSS |
| 数据库 | Supabase (PostgreSQL 17) + RLS |
| 部署 | Vercel (自动部署，push to main) |
| 定时任务 | GitHub Actions (每小时管道 + 每日日报) |
| LLM | DeepSeek/Step API (OpenAI 兼容接口) |
| 爬虫 | cheerio (HTML) + rss-parser (RSS) + undici (fetch) |

**关键要求：Node.js 22+**（Supabase JS v2 需要原生 WebSocket 支持）

---

## 三、目录结构

```
factoring-hot/
├── config/
│   ├── scoring.json          # 五维度评分配置 + 日报板块配置
│   └── sources.json          # 140 个信源定义（id/name/url/type/category/priority/rss/selector/active）
├── src/
│   ├── app/
│   │   ├── page.tsx          # 首页 - 热榜（按日期分组时间线）
│   │   ├── all/page.tsx      # 全部文章（分页+搜索+分类筛选）
│   │   ├── archive/page.tsx  # 归档页（⚠️ 当前是占位页，未实现）
│   │   ├── article/[id]/page.tsx  # 文章详情（实时抓取全文）
│   │   ├── topics/page.tsx   # 热门话题（从 topic_clusters 读取）
│   │   ├── report/page.tsx   # 日报
│   │   ├── report/weekly/page.tsx   # 周报
│   │   ├── report/monthly/page.tsx  # 月刊
│   │   ├── api/
│   │   │   ├── articles/route.ts     # GET 文章列表 / POST 批量更新
│   │   │   ├── articles/[id]/route.ts # GET 单篇文章
│   │   │   ├── fetch/route.ts        # POST 触发抓取
│   │   │   ├── report/route.ts       # GET/POST 日报
│   │   │   ├── weekly/route.ts       # GET 周报
│   │   │   ├── monthly/route.ts      # GET/POST 月刊
│   │   │   ├── cron/run-pipeline/route.ts  # GET 触发完整管道（cron保护）
│   │   │   └── public/
│   │   │       ├── items/route.ts    # 公开API（游标分页+ETag+限流）
│   │   │       ├── daily/route.ts    # 公开日报API
│   │   │       ├── daily/[date]/route.ts
│   │   │       ├── hot-topics/route.ts
│   │   │       └── version/route.ts  # API版本文档
│   │   └── feed/
│   │       ├── route.ts      # /feed.xml - 精选文章
│   │       ├── all/route.ts  # /feed/all.xml - 全部文章
│   │       ├── daily/route.ts # /feed/daily.xml - 日报
│   │       └── category/[cat]/route.ts  # /feed/category/{cat}.xml
│   ├── components/
│   │   ├── ArticleCard.tsx   # 文章卡片（含评分色标+时间格式化）
│   │   ├── CategoryFilter.tsx # 分类筛选按钮组
│   │   ├── DailyReportView.tsx # 日报渲染组件
│   │   ├── DateGroup.tsx     # 日期分组容器（时间线样式）
│   │   ├── Header.tsx        # 顶部导航
│   │   └── PeriodReportView.tsx # 周报/月刊渲染组件
│   ├── lib/
│   │   ├── supabase.ts       # Supabase 客户端（public + admin）
│   │   ├── classifier.ts     # 文章五分类分类器
│   │   ├── article-content.ts # 统一正文抓取与提取
│   │   ├── content-policy.ts # 统一选稿状态与评分门槛
│   │   ├── content-quality.ts # 确定性正文质量契约
│   │   └── public-api-utils.ts # 公开API工具（限流/ETag/游标/RSS构建）
│   ├── scripts/              # ⭐ 管道脚本（GitHub Actions 调用）
│   │   ├── run-pipeline.ts   # 管道入口：6步串行、失败即停
│   │   ├── fetch-sources.ts  # Step 1: 从在采信源抓取文章
│   │   ├── pre-filter.ts     # Step 2: 关键词+LLM相关性过滤
│   │   ├── enrich-articles.ts # Step 3: 正文补全+日期提取
│   │   ├── llm-score.ts      # Step 4: LLM五维度评分
│   │   ├── reconcile-selection.ts # Step 5: 统一策略校准状态
│   │   ├── cluster-events.ts # Step 6: bigram Jaccard话题聚类
│   │   ├── generate-reports.ts # 日报/周报/月刊生成（CLI）
│   │   ├── init-sources.ts   # 初始化信源数据到数据库
│   │   ├── cleanup.ts        # 清理30天前旧数据
│   │   ├── reclassify.ts     # 重新分类已有文章
│   │   └── backfill-excerpts.ts # 补填摘要
│   └── types/index.ts        # TypeScript 类型定义
├── supabase/schema.sql       # 完整数据库 DDL
├── .github/workflows/
│   ├── fetch.yml             # 每小时管道（fetch→prefilter→enrich→score→cluster）
│   └── daily-report.yml      # 每日00:00 UTC = 08:00 北京时间生成日报
├── .env.example              # 环境变量模板
├── next.config.js            # Next.js 配置 + RSS rewrite 规则
├── tailwind.config.ts
└── package.json
```

---

## 四、数据库表结构

| 表名 | 用途 | 关键字段 |
|---|---|---|
| `sources` | 信源管理 | id, name, url, type(government/association/media/thinktank/exchange), category, priority(T1/T1.5/T2), weight, rss, selector, active |
| `articles` | 文章 | id(UUID), title, link(UNIQUE), content, excerpt, pub_date, source_id, source_name, category, score, score_dimensions(JSONB), scored_at, scoring_method(rule/llm), pre_filtered, ai_reason, status(pending/selected/rejected), is_selected |
| `topic_clusters` | 话题聚类 | id, primary_article_id, primary_title, primary_score, related_article_ids, related_count, source_count, unique_sources, max_score, cluster_date |
| `daily_reports` | 日报 | id, report_date(UNIQUE), report_title, sections(JSONB), total_articles, executive_summary |
| `weekly_reports` | 周报 | id, year, week_number(UNIQUE), report_title, section_*(JSONB×5), executive_summary, key_insights, trend_analysis |
| `monthly_reports` | 月刊 | id, year, month(UNIQUE), report_title, section_*(JSONB×5), editorial_board(JSONB), executive_summary, monthly_overview, trend_charts |
| `events` | ⚠️ 旧事件表（已弃用，被 topic_clusters 取代） |
| `report_archives` | 归档（⚠️ 已定义但未使用） |

**文章分类体系（articles.category）：**
- `frontier` — 前沿解读
- `industry_model` — 行业前沿模式
- `regulatory` — 前沿监管新闻
- `dispute` — 前沿争议解决
- `normative` — 前沿规范文件

**注意：** sources.json 中的 category 是旧体系 (policy/market/risk/innovation)，文章入库后由 classifier.ts 重新分类为五体系。

---

## 五、数据管道（核心）

### 5.1 管道流程

GitHub Actions 每小时执行一次 `run-pipeline.ts`，5步串行：

| 步骤 | 脚本 | 功能 | 耗时 |
|---|---|---|---|
| 1 | fetch-sources.ts | 遍历在采信源，RSS/HTML抓取，去重入库 | ~3min |
| 2 | pre-filter.ts | 关键词匹配 + LLM批量相关性判断，标记 pre_filtered | ~5min |
| 3 | enrich-articles.ts | 实时抓取文章全文，补全 excerpt 和 pub_date | ~10min |
| 4 | llm-score.ts | LLM 五维度评分（每维度0-20，总分0-100），写入 score/score_dimensions/ai_reason | ~10min |
| 5 | cluster-events.ts | bigram Jaccard 相似度(阈值0.42) + Union-Find 聚类 → topic_clusters | ~1min |

**总耗时约 28-33 分钟。** 超时设置 35 分钟。

### 5.2 日报生成

每天 08:00 北京时间（00:00 UTC）由 `daily-report.yml` 触发 `generate-reports.ts daily`。

日报包含 7 个板块：今日头条(top5)、前沿解读、行业前沿模式、前沿监管新闻、前沿争议解决、前沿规范文件、深度解读(top5)。

### 5.3 周报/月刊

通过 CLI 手动触发或 API 端点生成：
```bash
npm run report:weekly -- 2026 28    # 2026年第28周
npm run report:monthly -- 2026 7    # 2026年7月
```

---

## 六、环境变量

```env
# Supabase
NEXT_PUBLIC_SUPABASE_URL=https://xxx.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...

# LLM（预过滤和评分用）
LLM_API_KEY=...
LLM_API_URL=https://api.deepseek.com/v1    # 或 Step API
LLM_MODEL=step-3.7-flash

# API 认证（POST 端点）
API_KEY=...

# Vercel
VERCEL_TOKEN=...

# 站点
# 生产主站是 workbuddy 托管域名，不是 vercel。写成 vercel 会让站点生成的
# canonical / OpenGraph / feed 链接全部指回那个国内打不开的域名。
NEXT_PUBLIC_SITE_URL=https://factoring-hot-news.app.workbuddy.host
NEXT_PUBLIC_SITE_NAME=供应链金融 HOT
```

**GitHub Actions Secrets 需要同步配置以上所有变量。**

---

## 七、前端页面现状

| 页面 | 路由 | 状态 | 说明 |
|---|---|---|---|
| 首页热榜 | `/` | ✅ 完成 | 按日期分组时间线，分类筛选+搜索+日期范围 |
| 全部文章 | `/all` | ✅ 完成 | 分页(50/页)+搜索+分类筛选 |
| 文章详情 | `/article/[id]` | ✅ 完成 | 评分+维度+AI理由+全文（实时抓取） |
| 热门话题 | `/topics` | ✅ 完成 | topic_clusters 最近14天 |
| 日报 | `/report` | ✅ 完成 | 7板块结构，fallback到最近日报 |
| 周报 | `/report/weekly` | ✅ 完成 | 侧边栏列表+5板块详情 |
| 月刊 | `/report/monthly` | ✅ 完成 | 侧边栏列表+5板块+封面品牌 |
| 归档 | `/archive` | ⚠️ 占位页 | 只显示"暂无归档报告"，无实际功能 |
| 公开API | `/api/public/*` | ✅ 完成 | 游标分页+ETag+限流(60/min/IP)+CORS |
| RSS | `/feed/*.xml` | ✅ 完成 | 4路feed（精选/全部/日报/分类） |

---

## 八、已知问题和待优化项

### 🔴 需要修复

1. **公开 API 限流**（2026-08-27 升级）— 默认仍为内存级限流；配置 `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` 环境变量后自动切换为 Redis 跨实例限流（Upstash 免费额度足够）。Redis 不可用时自动降级回内存限流。

### 🟡 可以优化

2. **部分历史维护脚本仍是一次性工具** — 运行前需先在预览或备份环境确认影响范围。

8. **管道并发保护**（2026-08-27 部分修复）— `/api/cron/run-pipeline` 已有基于 `pipeline_runs` 表的运行锁（需应用 `20260827_pipeline_run_lock.sql` 迁移；未应用时自动降级为无锁运行）。GitHub Actions 层已有 concurrency 组保护。

9. **`next.config.js` 中 `images.unoptimized: true`** — 禁用了所有图片优化，`remotePatterns` 配置形同虚设。有意为之：绕过 img-proxy 的 Content-Type 校验有 SSRF 风险，保留现状。

10. **周报/月刊定时自动生成**（2026-08-27 修复）— 周报在 daily-report.yml 中每日随日报生成；月刊由 monthly-report.yml 每月 1 日 09:00 北京时间自动生成上月月刊。

### 🟢 增强方向

11. **微信公众号文章接入** — wechat-sources.json 已有 25 个白名单账号（2026-08-27 新增 9 个），通过文章链接导入接口接入。
12. **PDF 导出** — `report_archives` 表已预留 pdf_url 字段，但无实现。
13. **邮件订阅** — 无实现。
14. **搜索增强**（2026-08-27 修复）— 已添加 pg_trgm GIN 索引迁移 `20260827_search_trgm_indexes.sql`，`ilike` 查询走索引；应用迁移后生效。

---

## 九、本地开发

```bash
# 安装依赖
npm install

# 本地开发
npm run dev

# 构建
npm run build

# 初始化信源数据到数据库
npm run init

# 手动运行完整/实时管道
npm run pipeline
npm run pipeline:realtime

# 单独运行某一步
npx tsx src/scripts/fetch-sources.ts      # 抓取
npx tsx src/scripts/pre-filter.ts         # 预过滤
npx tsx src/scripts/enrich-articles.ts    # 正文补全
npx tsx src/scripts/llm-score.ts          # LLM评分
npx tsx src/scripts/cluster-events.ts     # 聚类

# 生成报告
npm run report -- [date]
npm run report:weekly -- [year] [week]
npm run report:monthly -- [year] [month]

# 清理旧数据
npx tsx src/scripts/cleanup.ts
```

---

## 十、部署

### 10.1 真实拓扑（2026-12-10 核实）

**主站和镜像是两回事，判断状态时必须认清目标是谁。**

| 角色 | 域名 | 托管 | 说明 |
|---|---|---|---|
| **生产主站** | `factoring-hot-news.app.workbuddy.host` | WorkBuddy sites 沙箱 | 代码里 `src/lib/cloud-config.ts` 的 `endpoint`、`src/lib/agent-config.ts` 的 `NEXT_PUBLIC_SITE_URL` 默认值都指向它 |
| 镜像 | `factoring-hot.vercel.app` | Vercel | push 到 `main` 自动部署；同一份代码（字节数一致），但**国内访问不稳**——`vercel.app` 域名被 DNS 污染 |

两个最容易踩的坑：

1. **别用镜像的绿灯证明主站活着。** 2026-12-10 主站早上开始 502，`smoke.yml` 却一直全绿——因为它的 `BASE=` 指向 vercel 镜像，从头到尾没碰过主站。现已补上主站可达性检查。
2. **主站必须带 `?sharecode=TBE5HLSLE2`**，缺了会返回 **403「链接不完整」**。这是链接不完整，**不是站点故障**，不要当成故障去排查。

### 10.2 主站掉线恢复流程

#### 第一步：确认是不是真的掉了

不要用本机 `curl` 直接下结论——这台机器配过 `HTTP_PROXY=127.0.0.1:65258`（代理可能已死，会伪造 502），
且 `vercel.app` 域名被 DNS 污染。用下面这条，带 `--noproxy` 绕开代理：

```bash
curl -s --noproxy '*' -o /dev/null -w "HTTP %{http_code}  %{time_total}s\n" --max-time 30 \
  "https://factoring-hot-news.app.workbuddy.host/?sharecode=TBE5HLSLE2"
```

| 结果 | 含义 | 处理 |
|---|---|---|
| `200` | 正常 | 无需动作 |
| `403`（标题「链接不完整」） | 链接少了 sharecode，或者发布记录已失效 | 先补 sharecode 再测；仍 403 则走第二步 |
| `502` | 网关连不上上游实例，沙箱进程没在跑 | 走第二步 |
| `000` / 超时 | 本机网络问题（代理或 DNS） | 换 GitHub runner 验证：`gh workflow run smoke.yml` |

权威判断方式（不受本机网络影响）：

```bash
gh workflow run smoke.yml          # 手动触发生产检查
gh run list --workflow=smoke.yml --limit 1
gh run view <run-id> --log | grep -E "主站|状态="   # 看「生产主站可达性」四项
```

#### 第二步：重新部署（约 2 分钟）

主站是 WorkBuddy sites 沙箱托管的，**必须在 WorkBuddy 会话里调用 `workbuddy_sites_deploy` 工具**，
外部定时器 / CI 碰不到这个 API。完整参数：

```json
{
  "action": "deploy",
  "directory": "/Users/null/Claude/factoring-hot",
  "domainPrefix": "factoring-hot-news",
  "appName": "供应链金融 HOT",
  "language": "node",
  "port": 3000,
  "installCmd": "rm -rf .next && npm ci && npm run build",
  "startCmd": "npx next start -p 3000 -H 0.0.0.0",
  "userAskedToPublish": true
}
```

返回 `verified: true` 即成功，`shareLink` 就是恢复后的地址。**链接和 sharecode 不会变**，
云库数据、注册用户都不受影响（只覆盖静态产物和进程）。

#### 第三步：验证

```bash
B="https://factoring-hot-news.app.workbuddy.host"
for p in "/" "/all" "/topics" "/report" "/api/v1/version" "/feed.xml"; do
  printf "%-18s → " "$p"
  curl -s --noproxy '*' -o /dev/null -w "HTTP %{http_code}  %{size_download}B\n" --max-time 30 "$B$p?sharecode=TBE5HLSLE2"
done
```

全部 `200` 才算恢复。正常体量参考：`/` ≈ 268 KB、`/topics` ≈ 96 KB、`/feed.xml` ≈ 47 KB。

#### 第三步半：改完代码重新部署时，先读这条（2026-12-10 踩过）

沙箱工作区是**累加**的：重新部署只做「解压覆盖」，**不会删掉本地已删除的文件**。
所以如果你删了一个文件（哪怕是删 `loading.tsx` 这种纯结构文件），它会一直赖在沙箱里，
每次构建都把它编进去，表现是「本地对、线上错」，而且改多少次都没用。

同理，`installCmd` 里的 `rm -rf .next` 在复用沙箱中不一定生效；用 `mv` 更稳：

```jsonc
"installCmd": "mv .next /tmp/next-stale 2>/dev/null; npm ci && npm run build"
```

删除文件的那一次部署，必须把删除动作写进 `installCmd` 显式清掉（用 `mv` 绕开删除保护）：

```jsonc
"installCmd": "mv src/app/loading.tsx /tmp/gone-root 2>/dev/null; mv 'src/app/article/[id]/loading.tsx' /tmp/gone-article 2>/dev/null; mv .next /tmp/next-stale 2>/dev/null; npm ci && npm run build"
```

判断「这次真的重新构建了吗」的土办法：在要改的产物里放一个可读标记（例如 llms.txt 的
版本行），部署后 `curl` 一次看标记在不在。**在 = 构建跑过了，问题出在源码树里还留着旧文件；
不在 = 构建没跑，问题出在 installCmd。**

还有一个坑：本地用 `git reset --mixed origin/main` 对齐远程后，**索引里会把已经删除的文件
重新列出来**（磁盘上没有、`git ls-files` 里却有）。如果部署器按索引取文件清单，这两个文件
会被旧 blob 复活。核对办法：

```bash
ls src/app/loading.tsx 2>&1            # 磁盘：不存在
git ls-files | grep loading.tsx        # 索引：不该出现在这里
```

对齐远程请用 `git reset --hard origin/main`（前提是改动已经推上去了），不要用 `--mixed`。

### 10.3 为什么不做自动保活

考虑过用 GitHub Actions 定时 ping 主站防休眠，**不采用**，两个原因：

1. GitHub 的 `schedule` 在这个仓库实测每天只兑现约 1 次、延迟可达 10 小时量级（见 `fast-fetch.yml` 顶部注释），做不了 15 分钟级心跳。
2. 保活只能在实例活着时维持；实例真停了仍要靠 `workbuddy_sites_deploy` 拉起，而它需要 WorkBuddy 会话。等于给不可靠的东西再叠一层不可靠。

### 10.4 长期方案（未落地）

三条路的共同瓶颈是**备案域名**，不是平台选择：

| 方案 | 稳定性 | 国内可访问 | 前置条件 |
|---|---|---|---|
| WorkBuddy 沙箱（当前） | 实例会被回收，已实际故障 | 好 | 无 |
| Vercel | 稳定 | **差**（域名被污染） | 绑备案域名 |
| EdgeOne Pages | 稳定 | 默认域名可能 401 | 绑备案域名 |

**EdgeOne 迁移已尝试但失败**（2026-12-10）：`edgeone.json` 已配好（`nodeVersion 22.11.0`），
但 `edgeone makers deploy` 在 `global` 和 `overseas` 两个区都稳定报
`Failed to create workspace, please try again`，4 秒退出且未到 build 阶段。
账号 `100048457866` 此前建过 `factor-risk-monthly` 等项目，故判断是账号/服务层状态问题
（Pages 是否开通、配额、实名），需去 EdgeOne 控制台自查后再重试。

### 10.5 其他部署细节

- **Vercel 镜像**：push 到 `main` 即触发，同一份代码，可作内容对照与备份
- **GitHub Actions**：
  - `fetch.yml` — 定时运行管道
  - `fast-fetch.yml` — 实时管线，每 20 分钟叫醒，单轮最长 350 分钟；**自触发链依赖 `PIPELINE_PAT`，此 secret 目前不存在**，所以实际只能靠 schedule，每天 1~2 次
  - `daily-report.yml` — 每天 00:00 UTC 生成日报
  - `smoke.yml` — 生产面检查（含主站可达性、软 404、feed、鉴权、RSS）
- **两个 workflow 都需要 Node.js 22**（已配置）
- **Vercel 环境变量**和 **GitHub Secrets** 需同步配置第六节列出的所有变量

---

## 十一、评分体系

五维度，每维度 0-20 分，总分 0-100：

| 维度 | 字段名 | 含义 | 关键词示例 |
|---|---|---|---|
| 前沿解读 | frontier | 深度分析、趋势研究 | 解读、深度分析、趋势、白皮书 |
| 行业前沿模式 | industry_model | 业务创新、新模式、市场动态 | 首单、落地、创新、ABS、科技赋能 |
| 前沿监管新闻 | regulatory | 监管政策、法规变化 | 国务院、央行、监管、合规、政策 |
| 前沿争议解决 | dispute | 纠纷案例、风险事件、处罚 | 案例、判决、纠纷、处罚、爆雷 |
| 前沿规范文件 | normative | 规范性文件、行业标准 | 办法、规定、指引、征求意见 |

优先级权重：T1=1.3, T1.5=1.0, T2=0.7  
入选阈值：总分≥35 且 单维度≥8  
每日上限：40篇

---

## 十二、信源概况

共 62 个信源（46 个 active），按类型：

| 类型 | 数量 | 说明 |
|---|---|---|
| government | 13 | 政府监管机构（央行、外汇局、国资委、上海金管局、工信部等） |
| association | 11 | 行业协会（含商业保理专委会、各地保理/供应链金融协会） |
| media | 26 | 金融媒体（含澎湃·10%公司、界面新闻） |
| thinktank | 10 | 智库（含 9 个微信公众号白名单账号） |
| exchange | 5 | 交易所 |

**2026-08-27 新增信源（14 个）：**
- 网站信源 5 个（active）：国家外汇管理局、上海市地方金融监督管理局、国务院国资委、澎湃新闻·10%公司、界面新闻
- 微信白名单 9 个（import-only）：天逸集团、中企云链、联易融、简单汇、盛业、国新保理、远东宏信、金融监管研究院、普兰金服

信源配置文件：`config/sources.json`，每个信源包含 id/name/url/type/category/priority/weight/rss/selector/active 字段。微信信源另见 `config/wechat-sources.json`。

**新增信源后必须执行 `npm run init` 同步到数据库**（管道从 sources 表读取信源）。可用 `npx tsx scripts/verify-new-sources.ts` 验证选择器是否有效。

---

## 十三、关键设计决策记录

### 13.0 三条硬约束（2026-12-10 全站排查后新增）

1. **不要在 `src/app/`（根级）或会调用 `notFound()` 的 segment 下放 `loading.tsx`。**
   loading 边界会让 Next 先刷响应头再渲染主体，`notFound()` 落空，全站 404 变成
   「200 + 页面不存在」的软 404。复现：
   `curl -s -o /dev/null -w '%{http_code}' /article/00000000-0000-0000-0000-000000000000`
   —— 200 就是错了。
2. **凡是写给外部去打开的完整地址，一律用 `link(origin, path)` 拼**（`src/lib/agent-config.ts`）。
   云托管网关要求每个请求带 `?sharecode=`，爬虫和 Agent 不存 cookie，漏码就是 403 墙。
   唯一例外：OpenAPI 的 `servers.url` 不能带码（客户端会拼坏路径），改为声明 `sharecode` 参数。
3. **列表页的取数口径必须与文章详情页一致**：`pre_filtered=true` + `status='selected'` +
   `is_selected=true` + `content_quality='full'`。少任何一条，列表就会摆出点进去 404 的条目，
   或者把待复核的内部队列泄漏到前台。聚类表 `topic_clusters` 尤其容易漏——它是在**全部**
   预筛文章上跑的，里面混着大量 pending。

1. **为什么用 server-side API routes 而不是 client-side Supabase** — Vercel 构建时如果 NEXT_PUBLIC_* 环境变量未设置，client-side Supabase 会静默失败。改用 server-side API routes 更可靠。

2. **为什么 topic_clusters 取代 events 表** — events 表是最初设计，但实际聚类脚本 (cluster-events.ts) 使用 bigram Jaccard 算法，输出结构不同，所以新建了 topic_clusters 表。events 表保留但不再写入。

3. **为什么文章分类和信源分类不同** — sources.json 的 category (policy/market/risk/innovation) 是信源本身的属性。文章入库后由 classifier.ts 根据内容重新分类为五体系 (frontier/industry_model/regulatory/dispute/normative)。

4. **为什么用 GitHub Actions 而不是 Vercel Cron** — 管道运行需要 28-33 分钟，Vercel Serverless Functions 最长 5 分钟（即使 pro 也才 15 分钟），不够用。GitHub Actions 可设 35 分钟超时。

5. **LLM 选择** — 使用 DeepSeek/Step API（OpenAI 兼容接口），模型 step-3.7-flash。不用 OpenAI 是因为成本和速度考虑。

6. **文章时间格式** — 统一显示为 `2026年7月7日 14:30` 格式（年月日时分），不使用"刚刚"、"X小时前"等相对时间。

---

*本文档由 AI 基于代码分析生成，如有疑问请直接阅读对应源文件。*
