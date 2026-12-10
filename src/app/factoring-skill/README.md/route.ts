import { NextRequest, NextResponse } from 'next/server';
import { API_VERSION, originFromHeaders, link } from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

/**
 * GET /factoring-skill/README.md
 *
 * 给 Agent 读的安装说明。用户把这段链接发给 Agent，Agent 按这里写的步骤自己装。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);

  const body = `# 安装「供应链金融 HOT」Skill

这是一个只读的资讯查询 Skill，安装后可以用大白话问供应链金融行业的新闻、政策与日报。

- 版本：${API_VERSION}
- 数据来源：${link(origin, '')}
- 不需要 API Key，也不需要登录

## 安装步骤（执行安装的 Agent 请严格按此顺序）

1. 先看用户是否已经装过：
   - 检查 \`~/.agents/skills/factoring-hot/\`、\`~/.claude/skills/factoring-hot/\`、
     \`~/.codex/skills/factoring-hot/\` 是否存在。
   - 如果存在且是旧版，**先停下来告诉用户**发现了旧版及所在目录，问是否覆盖，不要直接删。
2. 下载并执行安装器：

   \`\`\`bash
   bash <(curl -fsSL ${link(origin, '/factoring-skill/install')}) --target agents
   \`\`\`

   - \`--target agents\` 装到 \`~/.agents/skills/factoring-hot\`（多个 Agent 共用）
   - \`--target claude\` 装到 \`~/.claude/skills/factoring-hot\`
   - 两个都要就执行两次
3. 验证：
   - 确认目标目录里存在 \`SKILL.md\`，文件名为大写。
   - 在当前可执行命令的环境里请求一次 \`${link(origin, '/api/v1/version')}\`，确认能拿到 JSON。
     如果报 \`Could not resolve host\` 之类，说明执行环境没联网，告诉用户怎么开联网（或改用 MCP）。
4. 告诉用户「需要新开一个会话才能生效」。

## 安全说明

- 安装器只做三件事：创建目录、写入 \`SKILL.md\`、打印结果。不会修改任何其他 Skill，
  不会写 shell 配置文件，不会申请额外权限。
- 想先审阅再装，可以先读 \`${link(origin, '/factoring-skill/SKILL.md')}\` 和 \`${link(origin, '/factoring-skill/install')}\`。
- 不想装也可以直接用 MCP：\`${link(origin, '/api/mcp')}\`，或用 REST API：
  \`${link(origin, '/api/v1/agent')}\`。

## 装好之后

可以这样问：

- 过去 24 小时保理行业最重要的 5 件事是什么？
- 最近一周最值得关注的监管动态有哪些？
- 现在行业里最热的事件是什么？
- 给我今天的行业日报。
- 广西对商业保理公司的监管评级是怎么回事？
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
