/**
 * 一次性清洗：把"待复核线索"这类编辑部内部流程痕迹从已发布的报告里移除。
 *
 * 背景：站点对外只发布终审内容。历史上日报会把未完成评分的 pending 文章
 * 单独列成「待复核线索」栏目，周/月报也在正文里写"其中终审精选 X 篇、
 * 待复核线索 Y 篇"——读者看到会以为站点没做完。生成逻辑已改，但已入库的
 * 报告还是旧文案，需要就地清理。
 *
 * 处理方式（不重跑 LLM，只改 jsonb）：
 *   1. 删掉 review_signals / source_signals 段落，以及标题含"待复核"的子栏目；
 *   2. executive_summary 按规则改写（见 lib/report-visibility 的 cleanReportSummary）；
 *   3. total_articles 只做减法（减去被移除条目数），不重新求和——历史报告
 *      的 total 与页面实际条数并不一一对应，重算会误伤。
 *
 * 用法：node --env-file-if-exists=.env.local ./node_modules/tsx/dist/cli.mjs \
 *        src/scripts/purge-review-signals.ts [--apply]
 * 默认只报告不写库，加 --apply 才落库。
 */

import { createClient } from '@supabase/supabase-js';
import {
  WORKFLOW_STATE_PATTERN,
  cleanReportSummary,
  isHiddenSection,
  isHiddenSubsection,
} from '@/lib/report-visibility';

function countArticles(node: any): number {
  if (!node || typeof node !== 'object') return 0;
  let n = Array.isArray(node.articles) ? node.articles.length : 0;
  if (Array.isArray(node.subsections)) {
    n += node.subsections.reduce((sum: number, sub: any) => sum + countArticles(sub), 0);
  }
  return n;
}

const SECTION_KEYS = [
  'section_frontier_interpretation', 'section_industry_model', 'section_regulatory_news',
  'section_dispute_resolution', 'section_normative_documents',
];

async function main() {
  const apply = process.argv.includes('--apply');
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  // ── 日报 ──
  const { data: daily } = await sb.from('daily_reports').select('*');
  let dailyChanged = 0;
  for (const row of (daily || []) as any[]) {
    const removed = (row.sections || []).filter((s: any) => isHiddenSection(s));
    const sections = (row.sections || []).filter((s: any) => !isHiddenSection(s));
    const removedCount = removed.reduce((sum: number, s: any) => sum + countArticles(s), 0);
    const total = Math.max(0, Number(row.total_articles ?? 0) - removedCount);
    const summary = cleanReportSummary(row.executive_summary);

    const dirty = removed.length > 0
      || WORKFLOW_STATE_PATTERN.test(JSON.stringify(sections))
      || summary !== row.executive_summary;
    if (!dirty) continue;

    dailyChanged++;
    if (dailyChanged <= 4) {
      console.log(`  日报 ${row.report_date}: 删段 ${removed.length}（含 ${removedCount} 篇），${row.total_articles} → ${total} 篇`);
      console.log(`     ${row.executive_summary}`);
      console.log(`   → ${summary}`);
    }
    if (apply) {
      const { error } = await sb.from('daily_reports')
        .update({ sections, total_articles: total, executive_summary: summary })
        .eq('report_date', row.report_date);
      if (error) console.error(`  ✗ ${row.report_date}: ${error.message}`);
    }
  }

  // ── 周报 / 月报 ──
  for (const table of ['weekly_reports', 'monthly_reports'] as const) {
    const { data: rows } = await sb.from(table).select('*');
    let changed = 0;
    for (const row of (rows || []) as any[]) {
      const patch: Record<string, any> = {};
      let removed = 0;
      let removedCount = 0;
      for (const key of SECTION_KEYS) {
        const section = row[key];
        if (!section) continue;
        const kept: any[] = [];
        for (const sub of section.subsections || []) {
          if (isHiddenSubsection(sub)) { removed++; removedCount += countArticles(sub); } else kept.push(sub);
        }
        if (kept.length !== (section.subsections || []).length) patch[key] = { ...section, subsections: kept };
      }
      const summary = cleanReportSummary(row.executive_summary);
      const dirty = removed > 0 || summary !== row.executive_summary || WORKFLOW_STATE_PATTERN.test(JSON.stringify(patch));
      if (!dirty) continue;

      changed++;
      patch.executive_summary = summary;
      patch.total_articles = Math.max(0, Number(row.total_articles ?? 0) - removedCount);
      if (changed <= 2) {
        console.log(`  ${table} ${row.year}-${row.week_number ?? row.month}: 删子栏目 ${removed} 个（含 ${removedCount} 篇）`);
        console.log(`   → ${summary.slice(0, 100)}`);
      }
      if (apply) {
        const q = table === 'weekly_reports'
          ? sb.from(table).update(patch).eq('year', row.year).eq('week_number', row.week_number)
          : sb.from(table).update(patch).eq('year', row.year).eq('month', row.month);
        const { error } = await q;
        if (error) console.error(`  ✗ ${row.year}-${row.week_number ?? row.month}: ${error.message}`);
      }
    }
    console.log(`  ${table}: ${changed} 条${apply ? '已清理' : '待清理'}`);
  }

  console.log(`\n日报：${dailyChanged} 条${apply ? '已清理' : '待清理'}`);
  if (!apply) console.log('（预览模式，加 --apply 才写库）');
}

main();
