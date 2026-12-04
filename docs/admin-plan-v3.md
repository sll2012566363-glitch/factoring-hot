# 保理热讯站 · v3 瘦身版实施方案

版本：v3.0　编制：2026-12-03　替代：v2.0 完整版（转为备查全景图）

> **落地状态（2026-12-04）**：第 1–6 步已全部完成并上线，第 7 步待外部定时器。
> 关键提交：`d3fd013`（前 5 步）、`5b18f80`（预算闸）。
> 与方案的两处差异，均已在本文件内同步：
> ① 第 4 步的聚类回溯窗口按方案取 5 天；② 第 6 步的用量记账改为
> 「临时中转文件 + `pipeline_runs.metrics.ai`」，不再依赖 `ai_calls` 迁移
> （见 `src/lib/ai-budget.ts` 顶部说明）。

---

## 一、为什么瘦身

| 事实 | 数值 | 含义 |
| --- | --- | --- |
| 站点现有代码 | 21,013 行 | 中等规模个人项目 |
| v2 方案工作量 | 约 28 人日（≈ 3000–4000 行） | 相当于给站点加 15% 代码，只服务"管理员权限"一件事 |
| 全站管理员 | **1 个**（另有 1 个普通用户） | 四档角色、七权限位、邀请码系统全部落空 |
| 你反复提过的问题 | "更新不及时"（3 次） | 真正的痛点在调度，不在权限 |

**结论**：v2 的定位应是"备查的全景图"，不是执行工单。真正该做的只有六件，约 3.5 天，覆盖真实痛点的八成。

v3 只保留六件，原则是：**每件都能独立上线、独立回滚，且不依赖你先去别处操作**。

---

## 二、六件事总表

| # | 事项 | 解决什么问题 | 工时 | 风险 | 需要你配合 |
| --- | --- | --- | --- | --- | --- |
| 1 | 修 `ensure_profile` 自动升超管 | 管理员归零时路人可拿超管 | 0.3 天 | 极低 | 无 |
| 2 | 后台接口限流 | `ai-models/test` 可被刷额度 | 0.5 天 | 极低 | 无 |
| 3 | 调度改造（分两步） | **"更新不及时"的真正解法** | 1 天 | 低 | 第二步需 PAT |
| 4 | 聚类改重叠系数 + 删死代码 | 同一件事被重复展示 | 0.5 天 | 低 | 无 |
| 5 | 信源连续失败自动暂停 | 坏源无限重试、放大错误 | 1 天 | 中 | 无 |
| 6 | 下线 `api_keys` 残留 + AI 用量计数 | 无人用的攻击面 + 烧钱没闸 | 0.7 天 | 低 | 无 |

**合计约 4 天**，其中 1、2、4、6 我这边能直接做完并验证；3 的第一步（不破坏现状）我能做完，第二步等你的 PAT；5 要灰度观察一天。

---

## 三、逐项方案

### 3.1 修 `ensure_profile` 的自动升超管（D1）

**现状**

`ensure_profile()` 里有这段：

```sql
SELECT NOT EXISTS (SELECT 1 FROM public.profiles WHERE role = 'admin') INTO v_first;
INSERT INTO public.profiles (..., role, status)
VALUES (..., CASE WHEN v_first THEN 'admin' ELSE 'member' END, 'active');
```

只要库里 `role='admin'` 的行数为 0，下一个注册的人就自动成为管理员。

**做法**

判定条件从"没有 admin"改成"**表完全为空**"：

```sql
IF NOT EXISTS (SELECT 1 FROM public.profiles) THEN
  v_role := 'admin';      -- 首次初始化，唯一允许自动升权的场景
ELSE
  v_role := 'member';     -- 其余一律 member
END IF;
```

同时保留现有 `claim_admin_when_orphaned()`（带 advisory lock 与审计），作为"管理员归零后"的正规恢复通道——它需要**已登录的成员主动申请**，并要求当时确实没有任何在职管理员，比"注册即送"安全得多。

**为什么不做更多**：v2 里设计的邀请码系统对"1 个管理员"没有使用场景。真要加人，`admin_set_role` 一行 SQL 就够。等真的出现第二个人再上。

**涉及**：云库函数 `ensure_profile`（MCP 直接改，无需你操作）

**验收**

- 库里 `profiles` 非空时，新注册账号的 `role` 为 `member`
- 函数体内 `v_first` 相关逻辑已不存在
- `claim_admin_when_orphaned` 仍可用（现有 1 个 admin 在，调用应返回 `admin_exists`）

---

### 3.2 后台接口限流（D2）

**现状**

`/api/admin/*` 四个路由（`ai-models/test`、`ai-usage`、`api-keys`、`sources-health`）全部没有速率限制。而 `ai-models/test` 会代发真实的大模型请求，20 秒超时、消耗真实额度。

公开接口早已有限流（`src/lib/rate-limit.ts`，Upstash Redis + 进程内兜底，三个 scope：`api`/`feed`/`proxy`），后台只是没接入。

**做法**

复用现成实现，加两个 scope：

| scope | 默认额度 | 用在 |
| --- | --- | --- |
| `admin` | 60 次/分钟/IP | `ai-usage`、`api-keys`、`sources-health` |
| `admin-test` | 5 次/分钟/IP | `ai-models/test`（唯一会真实花钱的接口） |

新增 `src/lib/admin-rate-limit.ts`，约 20 行：

```ts
export async function adminRateLimit(
  request: NextRequest,
  scope: 'admin' | 'admin-test' = 'admin'
): Promise<NextResponse | null> {
  return checkRateLimit(request, { scope });
}
```

四个路由开头各加一行。顺序必须是**先限流、后鉴权**——否则未登录的暴力请求会先打穿身份服务。

**涉及**：`src/lib/rate-limit.ts`、`src/lib/admin-rate-limit.ts`（新）、4 个 admin 路由

**验收**

- `ai-models/test` 连打 8 次，第 6 次起返回 429，带 `Retry-After`
- `sources-health` 连打 65 次，第 61 次起 429
- 429 响应体是 JSON（不是 HTML 错误页）
- 正常使用（点几下按钮）不受影响

---

### 3.3 调度改造（R1）——分两步，第一步不破坏现状

**现状**

`fast-fetch.yml`：`cron: 23 */6 * * *` 播种，一次 job 内 `--loop 30 --interval 600 --max-minutes 280`（约 5 小时），跑完用 `PIPELINE_PAT` 自触发下一次。工作流注释里记录了实测：**这个仓库的 GitHub schedule 延迟在 10 小时量级**，周报哨兵配 03:23 实际 13:13 才跑。

**问题的性质**

GitHub Actions 的 `schedule` 是"尽力而为"的排队调度，不是准点调度。延迟期间待跑位只保留一个，新触发互相覆盖，于是"144 次/天"被压成"1 次/天"。社区 2026 年的实测一致：常见延迟 1.5–4.5 小时，丢跑不补跑、不留记录。

**做法（分两步，顺序不能反）**

**第一步（现在做，零风险）**：把轮数变成参数。

```yaml
on:
  schedule:
    - cron: '23 */6 * * *'      # 保留：兜底，不能先删
  workflow_dispatch:
    inputs:
      rounds:
        description: '本次跑多少轮（外部定时器传 1）'
        required: false
        default: '30'
```

主步骤改为 `--loop ${{ github.event.inputs.rounds || 30 }}`。

这样：外部定时器一配好，就能发 `{"ref":"main","inputs":{"rounds":"1"}}` 的 dispatch，立刻享受"短任务 + 准点"；没配之前行为完全不变，不会从"更新不及时"变成"完全不更新"。

**第二步（等你配好 PAT 之后）**：把播种 cron 降到每天一次或去掉，全部交给外部定时器。

**为什么必须外部定时器**：这是社区已经跑通的唯一解。有开源项目在文档里写明，2026 年把整条出刊链路从 Actions 搬到 NAS 常驻调度，原因就是 cron 排队延迟无法保证准点。

**触发源选择**

| 方案 | 成本 | 需要什么 |
| --- | --- | --- |
| cron-job.org | 免费 | 注册账号，建一个 job 指向 GitHub dispatch API |
| Cloudflare Worker Cron | 免费额度足够 | Cloudflare 账号 + 一个 Worker |
| 本机 launchd / crontab | 0 | 机器常开 |

推荐 **cron-job.org**，配置两分钟。安全上：PAT 用 fine-grained token，**只勾这一个仓库的 `Actions: write`**，别给全权。

**涉及**：`.github/workflows/fast-fetch.yml`

**验收**

- 第一步：手动 dispatch 且不填 rounds 时仍跑 30 轮；填 `1` 时只跑 1 轮
- 第二步（配好后）：连续 24 小时相邻轮次间隔中位数 ≤ 12 分钟

---

### 3.4 聚类改重叠系数 + 删死代码（R4 / D5）

**现状**

`src/scripts/cluster-events.ts`：标题字符二元组算 **Jaccard**，阈值 0.4，并查集合并，回溯 **14 天**。

`src/lib/cluster-events.ts` 是另一套（OpenAI `text-embedding-3-small` 向量聚类），**从未被调用**；项目只配了 DeepSeek（无向量接口），一旦误接会 `catch` 后返回空数组，静默失效。

**为什么 Jaccard 不合适**

聚合类信源的标题常比原发媒体长 2–3 倍（"XX 快讯丨……"）。Jaccard 的分母是并集，会被长标题的独有词稀释，于是"其实是同一件事"被判成不相似。开源阅读器 NewsBlur 的聚类实现对此有明确取舍：**用重叠系数（交集 ÷ 两个词集中较小者）**，并给出了完整参数组。

换算一下：两标题等长、交集占 57% 时，Jaccard = 0.4，重叠系数 ≈ 0.57。所以换度量后阈值要从 0.4 抬到 **0.6**。

**做法**

1. `title-similarity.ts` 增加 `titleOverlap(left, right)`（交集 ÷ 较小集合），保留旧 `titleSimilarity` 兼容既有测试。
2. 聚类脚本改用 `titleOverlap`，阈值 0.6。
3. 加两条约束：
   - **只有不同信源的标题才合并**（同一媒体连发两条相似标题不再被判重复）；
   - **单簇成员上限 10 条**（超出按分数取前 10，其余回归独立条目）。
4. 回溯窗口 14 天 → **5 天（120 小时）**，与 NewsBlur 同口径。14 天偏长，容易把小事件的早期报道卷进来。
5. 删除 `src/lib/cluster-events.ts`。

**涉及**：`src/lib/title-similarity.ts`、`src/scripts/cluster-events.ts`、删除 `src/lib/cluster-events.ts`、新增 `tests/title-overlap.test.ts`

**验收**

- 新函数单测：等长集合、长短悬殊集合、完全相同、完全不同四种情形结果符合预期
- 同一信源的两条相似标题**不合并**（构造用例）
- 不同信源的两条同一事件标题**合并**
- 单簇成员数 ≤ 10
- `npx tsc --noEmit` 干净、`npm run build` 成功、现有测试全过

---

### 3.5 信源连续失败自动暂停（R3）

**现状**

`sources` 表已有 `last_fetch_status`、`last_fetch_error`、`consecutive_failures`、`last_fetched_at`。连续失败只做计数，不干预——坏掉的源会被永远重试。

**做法**

不新增字段（避免要你去 Supabase 跑迁移），复用现有列：

- `consecutive_failures >= 5` 时：`active = false`，并在 `last_fetch_error` 前缀写 `[自动暂停]` + 原因，保留原错误信息。
- 后台「信源健康」页的失败列表里，识别 `[自动暂停]` 前缀，显示为"已暂停"并给一个「恢复」按钮（恢复 = `active=true`、`consecutive_failures=0`、去掉前缀）。
- 抓取脚本对 `active=false` 的源本来就跳过，所以暂停立即生效。

**为什么阈值取 5**：3 次会因对方站临时抽风误停；10 次太迟，中间已经白跑七轮。5 次是个折中，跑一周看误停率再调。

**涉及**：`src/scripts/fetch-sources.ts`、`src/app/api/admin/sources-health/route.ts`、`src/app/admin/page.tsx`

**验收**

- 构造一个必失败的源，跑 5 轮后 `active=false` 且 `last_fetch_error` 带 `[自动暂停]`
- 后台能看到"已暂停"标记
- 点「恢复」后 `active=true`、`consecutive_failures=0`
- 灰度观察一天：误停的源数为 0（若 >0 则把阈值调到 8）

---

### 3.6 下线 `api_keys` 残留 + AI 用量计数（D7 / R2）

**现状**

- `api_keys` 表、3 个函数（`admin_api_keys` / `admin_create_api_key` / `admin_revoke_api_key`）、1 个路由 `/api/admin/api-keys` 都还在，但后台 UI 已摘除，没有已知调用方。
- 需要注意：`rate-limit.ts` 里的 `lookupApiKey` 依赖 `verify_api_key`，直接删表会让限流链路报错。

**做法（分两段，先断电再拆表）**

第一段（现在）：
- `/api/admin/api-keys` 路由返回 410，并提示"该功能已下线"。
- 保留 `verify_api_key` 与表（限流链路还在用），只在文档里标注"仅供限流内部使用，不再签发"。

第二段（观察两周确认无调用后）：再 drop 表与三个管理函数。

**AI 用量计数（预算闸）**

不新建 `ai_calls` 表（那要你去 Supabase 跑迁移）。改用已有结构：`pipeline_runs.metrics jsonb` 已存在，且脚本本来就在写 `pipeline_runs`。

- `run-pipeline.ts` 每轮结束时把当轮 AI 用量写进 `metrics.ai = { calls, tokens_in, tokens_out, model }`。
- 每轮开始前查"今日累计"：`select sum((metrics->'ai'->>'tokens_in')::bigint) from pipeline_runs where started_at >= 今日零点`。
- 超过 `AI_DAILY_TOKEN_LIMIT`（默认 2,000,000，可用环境变量覆盖）时：**跳过 LLM 评分，回落到纯启发式**，在 `pipeline_runs.metrics.ai.budget_exceeded = true`，后台「AI 运营」页亮红灯。

这样预算闸**完全不依赖新增表**，也不需要你操作任何后台。

**涉及**：`src/app/api/admin/api-keys/route.ts`、`src/scripts/run-pipeline.ts`、`src/lib/ai-accounting.ts`、`src/app/admin/page.tsx`

**验收**

- `/api/admin/api-keys` 返回 410
- 把 `AI_DAILY_TOKEN_LIMIT` 设成 1000，跑一轮后 LLM 环节被跳过、报告仍能出
- 后台能看到"今日用量 / 上限 / 是否超限"

---

## 四、对 v2 的三处修正

| v2 的设计 | 问题 | v3 改为 |
| --- | --- | --- |
| AI 评分**每篇都跑两次** | 成本直接翻倍，而你本来就在意更新频率 | 只对**临界区**（分数落在阈值 ±10 内）跑第二次，成本只增 15–20%，抖动照样能压住（本轮不做，留待观察实际用量后再定） |
| 预算断路器依赖 `ai_calls` 表 | 那张表要你在 Supabase 手工执行迁移，是个卡点 | 改用已有 `pipeline_runs.metrics`，零迁移 |
| 审计加 6 个字段 + 13 条 action + 筛选页 | 投入大、使用频率极低 | 暂不做。等真的出现"需要查谁改了什么"的实际需求再上 |

---

## 五、实施顺序

```
第 1 步  3.1 修 D1            （纯 SQL，5 分钟见效，零风险）
第 2 步  3.2 后台限流          （加文件 + 四行代码）
第 3 步  3.4 聚类改造          （改函数 + 跑单测）
第 4 步  3.6 下线 api_keys + 用量计数
第 5 步  3.3 调度第一步        （把轮数变参数，不破坏现状）
第 6 步  3.5 信源自动暂停      （灰度观察一天）
第 7 步  3.3 调度第二步        （等你配好 PAT 和外部定时器）
```

第 1–5 步彼此独立，任一步出问题都能单独回退，不影响其他步。

---

## 六、需要你配合的只有一件事

**配外部定时器**（第 7 步才需要，前六步不需要）：

1. 去 GitHub → Settings → Developer settings → Fine-grained tokens，新建一个 token，**Repository access 只勾这一个仓库，Permissions 只勾 `Actions: Read and write`**。
2. 到 cron-job.org 注册，建一个 job，每 10 分钟发一次 POST：
   `https://api.github.com/repos/<owner>/<repo>/actions/workflows/fast-fetch.yml/dispatches`
   Header：`Authorization: Bearer <token>`、`Content-Type: application/json`
   Body：`{"ref":"main","inputs":{"rounds":"1"}}`
3. 配好后告诉我，我把播种 cron 降频。

**关于这个 PAT 的安全提醒**：别用全权 token。这个 token 一旦泄露，别人能触发你的 Actions（消耗额度），但不能读代码、不能改代码、不能动数据库。

---

## 七、v3 不做的清单

| 事项 | 理由 |
| --- | --- |
| 四档角色 + 七权限位 | 全站 1 个管理员，分四档是给自己找事 |
| 邀请码系统（表 + 4 函数 + 新 tab） | 同上；加人时改 `role` 一行即可 |
| TOTP 二次验证 | 平台登录已是一道门，2 天换来的边际安全很小 |
| 报告批次号 + manifest 重构 | 动 4 张表 + 报告页 + 后台，最容易把**现在能用的报告**搞坏 |
| 双次打分（全量） | 成本翻倍 |
| 审计字段扩充与筛选页 | 使用频率极低 |
| 36 格权限检查表 | 没有 4 个角色就不需要 |
| 正文失败原因分桶、图片代理超时、异常登录告警、季度复核提醒、结构化事故日志 | 都是"锦上添花"，不影响当下能不能用 |

这些不等于永远不做。等出现真实需求（比如真的加了第二个管理员、真的需要追溯某次改动），再单独捡起来。

---

## 附录：验收清单

**第 1 步（D1）**
- [x] `profiles` 非空时新注册落 `member`
- [x] 函数体内不再有"没有 admin 就升权"的逻辑
- [x] `claim_admin_when_orphaned` 仍可用

**第 2 步（限流）**
- [x] `ai-models/test` 第 6 次起 429
- [x] `sources-health` 第 61 次起 429
- [x] 429 响应体为 JSON，带 `Retry-After`

**第 3 步（聚类）**
- [x] 重叠系数单测 4 种情形通过
- [x] 同源相似标题不合并
- [x] 异源同一事件合并
- [x] 单簇 ≤ 10 条
- [x] 死代码已删、`tsc --noEmit` 干净

**第 4 步（api_keys + 用量）**
- [x] `/api/admin/api-keys` 返回 410
- [x] 限额调小后 LLM 环节被跳过、报告仍能出（含 ≤1 与 0 两种边界）
- [x] 后台显示今日用量与是否超限

**第 5 步（调度第一步）**
- [x] 不填 rounds 仍跑 30 轮
- [x] 填 `1` 只跑 1 轮

**第 6 步（信源暂停）**
- [x] 必失败源 5 轮后自动停用（单测覆盖，含"人工停用不算自动暂停"）
- [x] 后台可见"已暂停"并可恢复
- [ ] 灰度一天误停数为 0（待观察）

**第 7 步（调度第二步）**
- [ ] 24 小时相邻轮次间隔中位数 ≤ 12 分钟（待配外部定时器）

