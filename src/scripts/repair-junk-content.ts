/**
 * 修复"正文其实是页面模板"的文章。
 *
 * 现象：前端渲染型站点（金融监管总局详情页等）的静态 HTML 里是 artTemplate
 * 占位符，抓下来入库就是 `发布时间：{{data.publishDate|dateFormat2}}…`。
 * 纯文本够长、结构像正文，于是被判为"全文"，最后上了首页头条。
 *
 * 做法：扫出 content/content_html 里占位符成片的文章，用 fetchArticleContent
 * 重抓一次（lib/fetch-source-body 已为这类站点配了 JSON 接口），重算质量分级。
 * 重抓仍拿不到真正文的，降级为 external，让它退出"全文"承诺。
 *
 * 用法：node --env-file-if-exists=.env.local ./node_modules/tsx/dist/cli.mjs \
 *        src/scripts/repair-junk-content.ts [--apply] [--limit=N]
 */

import { createClient } from '@supabase/supabase-js';
import { fetchArticleContent } from '@/lib/article-content';
import {
  TEMPLATE_PLACEHOLDER_MIN_HITS,
  contentQualityFields,
  templatePlaceholderCount,
} from '@/lib/content-quality';

async function main() {
  const apply = process.argv.includes('--apply');
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 50;

  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const { data: rows, error } = await sb
    .from('articles')
    .select('id, title, link, content, content_html, source_name, status')
    .in('status', ['selected', 'pending'])
    .order('pub_date', { ascending: false })
    .limit(2000);
  if (error) throw error;

  const junk = (rows || []).filter((row: any) => (
    templatePlaceholderCount(String(row.content || ''))
    + templatePlaceholderCount(String(row.content_html || ''))
  ) >= TEMPLATE_PLACEHOLDER_MIN_HITS);

  console.log(`扫描 ${rows?.length || 0} 篇，命中模板正文 ${junk.length} 篇`);
  if (!junk.length) return;

  let fixed = 0;
  for (const row of junk.slice(0, limit)) {
    const fetched = await fetchArticleContent((row as any).link);
    const usable = fetched?.text
      && templatePlaceholderCount(fetched.text) < TEMPLATE_PLACEHOLDER_MIN_HITS
      && fetched.text.length >= 80;

    const payload: Record<string, any> = usable
      ? {
        content: fetched!.text,
        content_html: fetched!.html || null,
        excerpt: fetched!.excerpt,
        ...contentQualityFields({ content: fetched!.text, content_html: fetched!.html }),
      }
      : {
        // 拿不到真正文：明确降级，别让它继续冒充"全文"
        content: null,
        content_html: null,
        excerpt: null,
        ...contentQualityFields({ content: null, content_html: null }),
      };

    console.log(`  ${usable ? '✓' : '×'} [${(row as any).source_name}] ${String((row as any).title).slice(0, 40)}`
      + ` → ${usable ? `${fetched!.text.length} 字，${payload.content_quality}` : `降级 ${payload.content_quality}`}`);

    if (apply) {
      const { error: updateError } = await sb.from('articles').update(payload).eq('id', (row as any).id);
      if (updateError) console.error(`    ✗ ${updateError.message}`);
      else fixed++;
    }
  }

  console.log(apply ? `\n✅ 已修复 ${fixed} 篇` : '\n（预览模式，加 --apply 才写库）');
}

main();
