import { createClient } from '@supabase/supabase-js';
import * as cheerio from 'cheerio';

/**
 * 回填：清理存量文章正文里混入的政府站无障碍/简繁转换工具条
 * （天津 jrgz.tj.gov.cn 等站正文顶部的「简体|繁体|无障碍|长者模式」按钮行 + zzms 无障碍 logo 图）。
 *
 * 用法：
 *   npm run toolbar:backfill            # 预览：只统计，不写库
 *   npm run toolbar:backfill -- --apply # 真正写库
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

const TOOLBAR_SELECTOR = [
  '#simplifiedLink', '#traditionalLink', '#translateLink', '#toolbarSwitch', '#zzmsbtn',
  '.wza-img', '.jgline',
  '[id*="simplifiedLink"]', '[id*="translateLink"]', '[id*="traditionalLink"]',
  '[id*="toolbarSwitch"]', '[id*="zzms"]', '[class*="wza-"]', '[class*="jgline"]',
].join(', ');

/** 清理单个 content_html 里的工具条；无变化时返回 null */
function cleanToolbar(html: string): string | null {
  const $ = cheerio.load(html, null, false);
  let changed = false;

  // 1) 找到含工具条元素的短文本块级包装（<p>/<div>/<section>），整体删除
  $(TOOLBAR_SELECTOR).each((_i, el) => {
    const $el = $(el);
    let $wrap = $el.parent();
    const tag = ($wrap[0] as any)?.tagName?.toLowerCase();
    if (tag && ['p', 'div', 'section', 'span'].includes(tag)) {
      const wrapText = $wrap.text().replace(/\s+/g, ' ').trim();
      if (wrapText.length < 40) {
        $wrap.remove();
        changed = true;
        return;
      }
    }
    // 兜底：单独删工具条元素本身
    $el.remove();
    changed = true;
  });

  // 2) 清掉残留的空块级元素（工具条删掉后剩下的空 <p> 等）
  $('p, div, section').each((_i, el) => {
    const $el = $(el);
    const text = $el.text().replace(/\s+/g, '').trim();
    if (!text && $el.find('img, video, iframe, a').length === 0) {
      $el.remove();
      changed = true;
    }
  });

  if (!changed) return null;

  // 3) 序列化后顺手删掉 HTML 注释（如「<!--切换时注意更新无障碍-->」）
  return $.html().replace(/<!--[\s\S]*?-->/g, '');
}

async function main() {
  console.log(`🔎 扫描含无障碍/简繁工具条的文章 ${APPLY ? '(写库模式)' : '(预览模式)'} limit=${LIMIT}\n`);

  // 先用 ilike 粗筛（命中任一工具条特征），再 JS 精确筛
  const { data, error } = await supabase
    .from('articles')
    .select('id, title, content_html')
    .not('content_html', 'is', null)
    .or('content_html.ilike.%simplifiedLink%,content_html.ilike.%translateLink%,content_html.ilike.%toolbarSwitch%,content_html.ilike.%zzmsbtn%,content_html.ilike.%wza-img%')
    .range(OFFSET, OFFSET + LIMIT - 1);

  if (error) {
    console.error('查询失败:', error.message);
    return;
  }

  const rows = (data || []) as Row[];
  console.log(`候选(粗筛): ${rows.length} 条\n`);

  let updated = 0;
  let failed = 0;
  let noChange = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i];
    const next = cleanToolbar(a.content_html!);
    if (!next) {
      noChange += 1;
      continue;
    }

    if (APPLY) {
      const { error: uerr } = await supabase.from('articles').update({ content_html: next }).eq('id', a.id);
      if (uerr) {
        failed += 1;
        console.log(`[${i + 1}/${rows.length}] ✗ ${a.title.substring(0, 28)} ${uerr.message}`);
        continue;
      }
    }
    updated += 1;
    console.log(`[${i + 1}/${rows.length}] ✓ ${a.title.substring(0, 32)}`);
  }

  console.log(`\n${APPLY ? '✅ 回填完成' : '🔎 预览完成（加 --apply 才写库）'} 改写: ${updated}, 无变化: ${noChange}, 失败: ${failed}, 候选: ${rows.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
