import { createClient } from '@supabase/supabase-js';
import { isDue, isoWeekSunday, monthEnd } from '@/lib/report-schedule';

async function main() {
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

  const { data: d } = await sb.from('daily_reports').select('report_date,total_articles');
  const badDaily = (d || []).filter((r: any) => !isDue(r.report_date));

  const { data: w } = await sb.from('weekly_reports').select('year,week_number,total_articles');
  const badWeekly = (w || []).filter((r: any) => !isDue(isoWeekSunday(r.year, r.week_number)));

  const { data: m } = await sb.from('monthly_reports').select('year,month,total_articles');
  const badMonthly = (m || []).filter((r: any) => !isDue(monthEnd(r.year, r.month)));

  console.log('待删除（未到出刊时间却被提前生成）：');
  badDaily.forEach((r: any) => console.log(`  日报 ${r.report_date} (${r.total_articles} 篇)`));
  badWeekly.forEach((r: any) => console.log(`  周报 ${r.year}-W${r.week_number} (${r.total_articles} 篇)`));
  badMonthly.forEach((r: any) => console.log(`  月报 ${r.year}-${r.month} (${r.total_articles} 篇)`));

  for (const r of badDaily) await sb.from('daily_reports').delete().eq('report_date', r.report_date);
  for (const r of badWeekly) await sb.from('weekly_reports').delete().eq('year', r.year).eq('week_number', r.week_number);
  for (const r of badMonthly) await sb.from('monthly_reports').delete().eq('year', r.year).eq('month', r.month);

  console.log(`\n已删除 ${badDaily.length + badWeekly.length + badMonthly.length} 条。到点后由定时任务重新生成。`);
}
main();
