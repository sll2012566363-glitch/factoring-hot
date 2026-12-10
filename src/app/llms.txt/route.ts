import { NextRequest, NextResponse } from 'next/server';
import {
  API_VERSION,
  CATEGORIES,
  V1_ENDPOINTS,
  RSS_FEEDS,
  MCP_TOOLS,
  SITE_NAME,
  originFromHeaders,
  link,
} from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

/**
 * GET /llms.txt
 *
 * 给大模型读的站点说明（llmstxt.org 格式）。只有这里有"这站是什么、有什么接口、
 * 什么不能拿去做"的完整口径，Agent 第一次访问本站时读这一个文件就够。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);

  const body = `# ${SITE_NAME}

> 供应链金融行业的资讯聚合站：110+ 个信源（含产业链上下游）每小时抓取，经关键词闸门与五维评分后，
> 每天 18:00 出日报、每周日 18:00 出周报、每月最后一天 18:00 出月报。匿名只读，无需注册与 API Key。
> 读接口默认 60 次/分钟/IP；持有站点签发的 API Key 可提到 600 次/分钟并按 key 单独计数（可选，非必需）。

- 版本：${API_VERSION}（schemaVersion 1）· 口径更新：2026-12-10
- 接口前缀：${link(origin, '/api/v1')}
- 注意：云托管主站每个请求都要带 ?sharecode=（缺了网关直接 403）。下文所有地址都已带好，直接复制即可；
  自己拼地址时把 sharecode 加在问号后面，不要加在路径中间。
- Agent 使用说明：${link(origin, '/api/v1/agent')}
- OpenAPI 3.1：${link(origin, '/openapi-v1.json')}
- MCP 服务：${link(origin, '/api/mcp')}（Streamable HTTP，无状态，无需鉴权）

## 站点结构

- [编辑精选](${link(origin, '/')})：当日主推与分栏精选
- [实时动态](${link(origin, '/all')})：按时间倒序的全部终审动态
- [主题追踪](${link(origin, '/topics')})：多信源热点事件 + 按议题归类的行业动态
- [区域观察](${link(origin, '/regions')})：按省市看地方监管与协会动态
- [行业日报](${link(origin, '/report')})：每天 18:00 一期，往期可在页内切换
- [周度复盘](${link(origin, '/report/weekly')})：每周日 18:00 一期，往期可在页内切换
- [月度观察](${link(origin, '/report/monthly')})：每月最后一天 18:00 一期，往期可在页内切换
- [关于本站](${link(origin, '/about')})：口径、评分与信源说明
- [Agent 接入](${link(origin, '/agent')})：Skill / MCP / RSS / API 四种接入方式

## 接口

${V1_ENDPOINTS.map(e => `- [${e.path}](${link(origin, e.path)})：${e.summary}（${e.params || '无需参数'}；建议频率：${e.cadence}）`).join('\n')}

## 栏目（category 参数取值）

${CATEGORIES.map(c => `- \`${c.id}\`：${c.name}——${c.desc}`).join('\n')}

## RSS

${RSS_FEEDS.map(f => `- [${f.name}](${link(origin, f.path)})：${f.desc}`).join('\n')}
- 分类订阅：/feed/category/{id}.xml，id 取上面的栏目值

## MCP 工具

${MCP_TOOLS.map(t => `- \`${t.name}\`：${t.summary}`).join('\n')}

## 内容边界

- 标题与摘要是对原文的整理，只作资料。数字、政策文号、当事人名称与原话，必须回原文核对。
- 只收录终审通过、正文可用的文章；编辑部内部队列（待复核）不对外。
- 报告有固定出刊时间，未到点返回 404 并给出 publish_at，不要当成"暂无内容"。
- 评分为内部排序用的关注度分，不是质量评级。
- 摘要与推荐理由由模型生成，可能出错；站内阅读页与原文链接优先。

## 使用条款

- 匿名只读、免费，适合个人阅读、研究与内部工具。
- 对外商业产品、收费服务、代理接口或批量再分发，须先取得书面授权。
- 请不要绕过限流（默认 60 次/分钟/IP），也不要伪造 User-Agent。
- 内容版权归原作者与信源所有；转载须回到原文取得许可。
`;

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300, s-maxage=600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
