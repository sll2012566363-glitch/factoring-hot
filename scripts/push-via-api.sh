#!/bin/bash
# 用 GitHub Git Data API 把本地改动提交到远程 main。
#
# 为什么不用 git push：sandbox 里 git 走代理会 HTTP2 framing / Empty reply，
# 直连 443 也超时；而 gh（走 api.github.com）是通的，所以改用 API 逐 blob 提交。
#
# 工作方式：拿远程当前 tree 的 path→blob sha 映射，和本地 `git hash-object` 对比，
# 只上传真正变了的文件（git 的 blob sha 是内容哈希，两边算法一致，可以直接比）。
set -euo pipefail

# gh 从 stdin 读东西时会一直挂着（表现为「跑很久没有任何输出」）。
# 提交信息走 $1，不需要 stdin，直接断掉，避免后台执行时无声挂死。
exec </dev/null

REPO="sll2012566363-glitch/factoring-hot"
cd "$(dirname "$0")/.."

BASE_COMMIT=$(gh api "repos/$REPO/git/ref/heads/main" --jq .object.sha)
BASE_TREE=$(gh api "repos/$REPO/git/commits/$BASE_COMMIT" --jq .tree.sha)
echo "远程 base: commit=$BASE_COMMIT tree=$BASE_TREE"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

gh api "repos/$REPO/git/trees/$BASE_TREE?recursive=1" > "$WORK/remote-tree.json"

# 远程 path → sha（只看 blob）
python3 - "$WORK/remote-tree.json" > "$WORK/remote-map.txt" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
for item in data.get("tree", []):
    if item.get("type") == "blob":
        print(f"{item['path']}\t{item['sha']}")
PY

declare -a ENTRIES=()
UPLOADED=0
DELETED=0

# 本地文件：只处理内容与远程不同的
# 注意必须带 --others --exclude-standard：原来只跑 `git ls-files`（仅列已跟踪文件），
# 新建但未 `git add` 的文件不会进提交——2026-12-05 双语功能上线时 i18n.ts / translate.ts
# 及两个测试文件就是这样被静默漏掉，远程一构建就 import 不到。
while IFS= read -r f; do
  [ -f "$f" ] || continue
  LOCAL_SHA=$(git hash-object "$f")
  REMOTE_SHA=$(awk -F'\t' -v p="$f" '$1==p{print $2}' "$WORK/remote-map.txt")
  if [ "$LOCAL_SHA" = "$REMOTE_SHA" ]; then
    continue
  fi

  python3 - "$f" > "$WORK/blob-body.json" <<'PY'
import base64, json, sys
with open(sys.argv[1], 'rb') as fh:
    print(json.dumps({"content": base64.b64encode(fh.read()).decode(), "encoding": "base64"}))
PY
  SHA=$(gh api -X POST "repos/$REPO/git/blobs" --input "$WORK/blob-body.json" --jq .sha)
  ENTRIES+=("{\"path\":\"$f\",\"mode\":\"100644\",\"type\":\"blob\",\"sha\":\"$SHA\"}")
  UPLOADED=$((UPLOADED+1))
  echo "  ↑ $f"
done < <(git ls-files --cached --others --exclude-standard)

# 远程有、本地没有的文件 → 删除（tree 里 sha 置 null）
while IFS=$'\t' read -r p _sha; do
  [ -n "$p" ] || continue
  if [ ! -e "$p" ]; then
    ENTRIES+=("{\"path\":\"$p\",\"mode\":\"100644\",\"type\":\"blob\",\"sha\":null}")
    DELETED=$((DELETED+1))
    echo "  ✗ 删除 $p"
  fi
done < "$WORK/remote-map.txt"

if [ ${#ENTRIES[@]} -eq 0 ]; then
  echo "✅ 本地与远程内容一致，无需提交"
  exit 0
fi

python3 - "$BASE_TREE" > "$WORK/tree-body.json" <<PY
import json
entries = json.loads('''[$(IFS=,; echo "${ENTRIES[*]}")]''')
print(json.dumps({"base_tree": "$BASE_TREE", "tree": entries}))
PY

NEW_TREE=$(gh api -X POST "repos/$REPO/git/trees" --input "$WORK/tree-body.json" --jq .sha)
echo "新 tree=${NEW_TREE}（更新 ${UPLOADED}，删除 ${DELETED}）"

MSG="${1:-chore: 同步本地改动}"

python3 - "$NEW_TREE" "$BASE_COMMIT" "$MSG" > "$WORK/commit-body.json" <<'PY'
import json, sys
tree, parent, msg = sys.argv[1], sys.argv[2], sys.argv[3]
print(json.dumps({"message": msg, "tree": tree, "parents": [parent]}))
PY

NEW_COMMIT=$(gh api -X POST "repos/$REPO/git/commits" --input "$WORK/commit-body.json" --jq .sha)
gh api -X PATCH "repos/$REPO/git/refs/heads/main" -f sha="$NEW_COMMIT" --jq '"✅ 远程 main → \(.object.sha)"'
