import { createClient } from '@supabase/supabase-js';
import { rewriteLegacyImgProxy } from '../lib/img-proxy';

/**
 * 回填：把存量文章正文里的 `/api/img-proxy?url=<percent-encoded>` 改写成 `/api/img-proxy?u=<base64url>`。
 * 背景：WAF 拦明文外部 URL，base64url 可穿透。只改 content_html 里旧格式的图片地址，其余原样不动。
 *
 * 用法：
 *   npm run img-proxy:backfill            # 预览：只统计，不写库
 *   npm run img-proxy:backfill -- --apply # 真正写库
 * 可选 --limit N / --offset N 分批。
 */

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const APPLY = process.argv.includes('--apply');
const offsetArg = process.argv.indexOf('--offset');
const OFFSET = offsetArg > -1 ? parseInt(process.argv[offsetArg + 1], 10) || 0 : 0;
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg > -1 ? parseInt(process.argv[limitArg + 1], 10) || 10000 : 10000;

interface Row {
  id: string;
  title: string;
  content_html: string | null;
}

const OLD_RE = /\/api\/img-proxy\?url=/;

async function main() {
  console.log(`🔎 扫描含旧格式 /api/img-proxy?url= 的文章 ${APPLY ? '(写库模式)' : '(预览模式)'} limit=${LIMIT}\n`);

  // 先粗略拉有 content_html 的文章，再用 JS 精确筛旧格式（PostgREST 的 ilike 对 ? 需转义，这里干脆 JS 筛）
  const { data, error } = await supabase
    .from('articles')
    .select('id, title, content_html')
    .not('content_html', 'is', null)
    .ilike('content_html', '%img-proxy%url=%')
    .range(OFFSET, OFFSET + LIMIT - 1);

  if (error) {
    console.error('查询失败:', error.message);
    return;
  }

  const list = ((data || []) as Row[]).filter((a) => a.content_html && OLD_RE.test(a.content_html));
  console.log(`需要改写: ${list.length} 条\n`);

  let updated = 0;
  let failed = 0;

  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    const nextHtml = rewriteLegacyImgProxy(a.content_html!);
    if (nextHtml === a.content_html) continue; // 无变化（理论不会，因为已筛过）

    if (APPLY) {
      const { error: uerr } = await supabase.from('articles').update({ content_html: nextHtml }).eq('id', a.id);
      if (uerr) {
        failed += 1;
        console.log(`[${i + 1}/${list.length}] ✗ ${a.title.substring(0, 28)} ${uerr.message}`);
        continue;
      }
    }
    updated += 1;
    console.log(`[${i + 1}/${list.length}] ✓ ${a.title.substring(0, 32)}`);
  }

  console.log(`\n${APPLY ? '✅ 回填完成' : '🔎 预览完成（加 --apply 才写库）'} 改写: ${updated}, 失败: ${failed}, 总计: ${list.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
