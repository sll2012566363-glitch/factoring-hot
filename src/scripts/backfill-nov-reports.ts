import { generateDailyReport, generateMonthlyReport } from './generate-reports';

/**
 * 补生成 11 月报告（2026-11）。
 * 背景：11 月 DeepSeek 老 key 未实名，LLM 全挂，预筛退回纯关键词 → 982 篇被 reject，
 * 仅 17 篇 selected，导致 11 月日报 0 期、月刊缺失。现 LLM 已恢复，但 11 月存量只有 17 篇入选，
 * 按用户要求「补生成稀疏版」——期次完整，内容偏空。
 *
 * 用法：FORCE_REPORT_REBUILD=true npm run report:nov-backfill
 *   可选 --monthly-only 只补月刊；--daily-only 只补日报。
 */

const ONLY = process.argv.includes('--monthly-only')
  ? 'monthly'
  : process.argv.includes('--daily-only')
    ? 'daily'
    : 'both';

async function main() {
  const year = 2026;
  const month = 11;

  if (ONLY !== 'daily') {
    console.log('📊 补生成 11 月刊...\n');
    await generateMonthlyReport(year, month);
    console.log('');
  }

  if (ONLY !== 'monthly') {
    console.log('📅 补生成 11 月日报（11-01 ~ 11-30）...\n');
    for (let day = 1; day <= 30; day += 1) {
      const date = `2026-11-${String(day).padStart(2, '0')}`;
      await generateDailyReport(date);
    }
  }

  console.log('\n✅ 11 月报告补生成完成');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
