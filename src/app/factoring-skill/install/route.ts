import { NextRequest, NextResponse } from 'next/server';
import { link, originFromHeaders } from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

/**
 * GET /factoring-skill/install
 *
 * 安装器：只创建目录、写入 SKILL.md，不改其它 Skill、不写 shell 配置。
 * 用 bash <(curl -fsSL ...) 执行，所以必须保证 POSIX 下能跑通。
 */
export async function GET(request: NextRequest) {
  const origin = originFromHeaders(request.headers);

  const script = `#!/usr/bin/env bash
# 供应链金融 HOT Skill 安装器
# 用法：
#   bash <(curl -fsSL ${link(origin, '/factoring-skill/install')}) --target agents
#   bash <(curl -fsSL ${link(origin, '/factoring-skill/install')}) --target claude
set -euo pipefail

ORIGIN="${origin}"
TARGET="agents"

usage() {
  cat <<'USAGE'
安装「供应链金融 HOT」Skill（只读资讯查询）

用法:
  install --target agents   # 装到 ~/.agents/skills/factoring-hot（多个 Agent 共用）
  install --target claude   # 装到 ~/.claude/skills/factoring-hot
  install --help

说明:
  - 只创建目录并写入 SKILL.md，不修改其它 Skill，不写 shell 配置。
  - 已存在旧版时会原地覆盖 SKILL.md，不会删除目录里的其它文件。
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      TARGET="\${2:-}"
      shift 2
      ;;
    --target=*)
      TARGET="\${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

case "$TARGET" in
  agents) DIR="$HOME/.agents/skills/factoring-hot" ;;
  claude) DIR="$HOME/.claude/skills/factoring-hot" ;;
  *)
    echo "错误: --target 只能是 agents 或 claude，收到 '$TARGET'" >&2
    exit 2
    ;;
esac

if ! command -v curl >/dev/null 2>&1; then
  echo "错误: 需要 curl 才能下载 SKILL.md" >&2
  exit 1
fi

mkdir -p "$DIR"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

if ! curl -fsSL "${link(origin, '/factoring-skill/SKILL.md')}" -o "$TMP"; then
  echo "错误: 下载 SKILL.md 失败，请检查网络或稍后重试" >&2
  exit 1
fi

if ! grep -q "^name: factoring-hot" "$TMP"; then
  echo "错误: 下载到的内容不是预期的 SKILL.md，已中止" >&2
  exit 1
fi

cp "$TMP" "$DIR/SKILL.md"

echo "已安装到: $DIR/SKILL.md"
echo "下一步: 新开一个会话，然后问「过去 24 小时保理行业最重要的 5 件事是什么？」"
`;

  return new NextResponse(script, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'Access-Control-Allow-Origin': '*',
    },
  });
}
