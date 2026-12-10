import { NextRequest, NextResponse } from 'next/server';
import {
  API_VERSION,
  CATEGORIES,
  V1_ENDPOINTS,
  ERROR_CODES,
  CADENCE_TIPS,
  MCP_TOOLS,
  SITE_NAME,
  originFromHeaders,
  link,
} from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/agent
 *
 * 给 Agent 读的使用说明（Markdown）。Skill 读的就是这份，
 * 所以这里的每条地址、每个参数都必须和实现一致。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);

  const categoryTable = CATEGORIES.map(
    c => `| ${c.name} | \`category=${c.id}\` | ${c.desc} |`,
  ).join('\n');

  const endpointTable = V1_ENDPOINTS.map(
    e => `| ${e.path} | ${e.summary} | ${e.params || '—'} | ${e.cadence} |`,
  ).join('\n');

  const errorTable = ERROR_CODES.map(e => `| ${e.status} | ${e.meaning} | ${e.action} |`).join('\n');

  const mcpTable = MCP_TOOLS.map(t => `| \`${t.name}\` | ${t.summary} |`).join('\n');

  const body = `# ${SITE_NAME} · Agent 使用说明

版本 ${API_VERSION} · 匿名只读 · 无需注册 · 无需 API Key
站点：${link(origin, '')}
接口前缀：${link(origin, '/api/v1')}
说明：云托管主站每个请求都要带 ?sharecode=（下文示例都是完整地址，直接复制即可）。

> 读接口一直可以匿名调用，不需要任何凭据。若调用量较大，可向站点管理员申请一把 API Key：
> 带上它之后按 key 单独计数、额度更高（默认 600 次/分钟），不再与同 IP 的其他调用方挤同一份额度。
> 用法：请求头加 \`x-api-key: bhk_xxxxxxxx_...\` 或 \`Authorization: Bearer bhk_xxxxxxxx_...\`。
> 没有 key 也能正常用，只是额度是匿名的 60 次/分钟。

## 这是什么

供应链金融行业的资讯聚合站。110+ 个信源（监管机构、地方金融管理局、产业链协会、
行业协会、交易所、专业媒体）每小时抓取，经关键词闸门与五维评分后，每天 18:00 出日报、
每周日 18:00 出周报、每月最后一天 18:00 出月报。

## 最小可用路径

1. 「最近发生了什么」：
   \`GET ${link(origin, '/api/v1/items?mode=selected&window=24h&limit=20')}\`
2. 「现在最热的事」：
   \`GET ${link(origin, '/api/v1/hot-topics?limit=10')}\`
3. 「今天的日报」：
   \`GET ${link(origin, '/api/v1/dailies/latest')}\`
4. 「这周 / 这月的大事」：
   \`GET ${link(origin, '/api/v1/weeklies/latest')}\` · \`GET ${link(origin, '/api/v1/monthlies/latest')}\`

## 接口

| 路径 | 用途 | 主要参数 | 建议频率 |
| --- | --- | --- | --- |
${endpointTable}

## items 的参数

- \`mode\`：\`selected\`（编辑精选）或 \`all\`（全部终审动态），默认 \`all\`。
- \`window\`：\`24h\` 或 \`7d\`；也可改用 \`since=<ISO 时间>\`，两者同时给时以 since 为准。
- \`category\`：见下表，不传则包含全部栏目。
- \`q\`：在标题、摘要与正文中做关键词匹配。
- \`limit\`：1–100，默认 20（旧参数名 \`take\` 仍可用）。
- \`cursor\`：把上次响应的 \`nextCursor\` 原样传回，用于向后翻页。

| 栏目 | 参数 | 收录什么 |
| --- | --- | --- |
${categoryTable}

## items 单条字段

\`id\` 文章 id（站内 \`/article/{id}\` 可读全文）· \`title\` 标题 · \`url\` 原文链接 ·
\`permalink\` 站内阅读页（推荐引用这个）· \`source\` 信源名 · \`publishedAt\` 原文发布时间 ·
\`summary\` 摘要 · \`category\` 栏目 id · \`score\` 关注度原始分 · \`scoreDimensions\` 五维明细 ·
\`contentTier\` 正文可用性（\`full\` 才可站内读全文）。

## 刷新与缓存

${CADENCE_TIPS.map(t => `- ${t}`).join('\n')}

## 出错怎么办

| 状态 | 含义 | 处理 |
| --- | --- | --- |
${errorTable}

## 内容边界（重要）

- 标题与摘要是对原文的整理，**只能当资料**。数字、政策文号、当事人名称、原话，
  必须用 \`url\` 回原文核对后再引用。
- 只收录终审通过、正文可用的文章；编辑部内部队列（待复核）不通过任何公开接口暴露。
- 日报、周报、月报有固定出刊时间，没到点返回 404 并给出 \`publish_at\`，不要当成"暂无内容"。
- 评分是内部排序用的关注度分，不是质量评级，不要用它对内容下结论。

## 目前做不到的

- 不做历史全量检索：\`items\` 默认按发布时间倒序返回已收录内容，指定 \`window\` 可限制到近 7 天；
  更早的期次请看已出刊的日报/周报/月报。
- 不提供全文 API：全文请在站内阅读页查看（\`contentTier=full\` 的条目可读）。
- 没有写接口，也不提供评论、点赞等交互能力。

## 也可以走 MCP

支持远程 MCP 的客户端（Claude 桌面版、Cursor、Cherry Studio 等）填
\`${link(origin, '/api/mcp')}\` 即可，工具与上面的接口一一对应：

| 工具 | 能做什么 |
| --- | --- |
${mcpTable}
`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
