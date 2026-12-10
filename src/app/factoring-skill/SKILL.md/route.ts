import { NextRequest, NextResponse } from 'next/server';
import { API_VERSION, CATEGORIES, originFromHeaders, link } from '@/lib/agent-config';
import { rateLimitFor } from '@/lib/public-api-utils';

export const dynamic = 'force-dynamic';

/**
 * GET /factoring-skill/SKILL.md
 *
 * 可直接被 Agent Skills 消费的 SKILL.md。地址按请求域名生成，
 * 免得 Skill 里写死域名，换个部署就找不到接口。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);

  const body = `---
name: factoring-hot
description: >
  查询保理（factoring）与供应链金融行业资讯。当用户问保理、供应链金融、应收账款、
  融资租赁、商业保理公司监管、保理纠纷、ABS/供应链票据等行业的新闻、政策、热点、
  日报周报时使用。也适用于"最近有什么新消息""现在最热的是什么""给我今天的日报"
  这类泛问。数据来自 ${link(origin, '')}。
version: ${API_VERSION}
---

# 供应链金融 HOT

供应链金融行业的资讯聚合站。110+ 个信源（含产业链上下游）每小时抓取，经关键词闸门与五维评分后出刊。
全部接口匿名只读，不需要 API Key。

## 先做什么

拿到问题后，按类型选一个接口（都用 GET，返回 JSON）：

| 用户在问 | 调用 |
| --- | --- |
| 最近发生了什么 / 最新消息 | \`${link(origin, '/api/v1/items?mode=selected&window=24h&limit=20')}\` |
| 更宽的时间范围 | 把 \`window\` 换成 \`7d\` |
| 某个关键词 | \`${link(origin, '/api/v1/items?q=<关键词>&window=7d&limit=20')}\` |
| 现在最热的事 | \`${link(origin, '/api/v1/hot-topics?limit=10')}\` |
| 今天的日报 | \`${link(origin, '/api/v1/dailies/latest')}\` |
| 某一期日报 | \`${link(origin, '/api/v1/dailies/{YYYY-MM-DD}')}\` |
| 这周的大事 | \`${link(origin, '/api/v1/weeklies/latest')}\` |
| 这月的大事 | \`${link(origin, '/api/v1/monthlies/latest')}\` |
| 单篇文章详情 | \`${link(origin, '/api/v1/items?...')}\` 里的 \`id\` → 站内 \`/article/{id}\` |

栏目过滤（\`category\` 参数）：
${CATEGORIES.map(c => `- \`${c.id}\`：${c.name}——${c.desc}`).join('\n')}

完整说明（含参数、字段、错误码）读 \`${link(origin, '/api/v1/agent')}\`；
机器可读的接口定义在 \`${link(origin, '/openapi-v1.json')}\`。

## 回答时怎么写

1. 先说时间范围（"过去 24 小时""本周"），因为数据本身就是按时段取的。
2. 每条给：标题、信源、时间、一句中文摘要、站内链接。
3. 不要编造条目。接口返回为空就直说这段时间没有符合条件的资讯。
4. 报告类内容（日报/周报/月报）已有总述，可以引用，但要标清是哪一期。
5. 用户问"来龙去脉"时，用热点接口拿到同一事件的多篇报道，再逐条对比，不要凭单篇下结论。

## 边界（重要）

- 标题与摘要是对原文的整理，只能当资料。数字、政策文号、当事人名称、原话，
  必须回原文核对后再引用——原文链接在每条数据的 \`url\` 字段。
- 只收录终审通过、正文可用的文章；没有"内部稿""待审核"这类内容。
- 日报 18:00、周报每周日 18:00、月报每月最后一天 18:00（均为北京时间）出刊；
  未到点会返回 404 并给出 \`publish_at\`，这不是"没有内容"。
- \`score\` 是内部排序用的关注度分，不是质量评级，不要拿它做结论。
- 限流：接口 ${rateLimitFor('api')} 次/分钟/IP，RSS ${rateLimitFor('feed')} 次/分钟/IP，
  超了返回 429，按 Retry-After 等，不要并发重试。

## 也可以走 MCP

如果宿主客户端支持远程 MCP，直接连 \`${link(origin, '/api/mcp')}\`，工具与上面的接口一一对应，
无需安装本 Skill。
`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
