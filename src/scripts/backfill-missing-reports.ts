import { generateDailyReport, generateWeeklyReport } from './generate-reports';

/**
 * 补生成历史缺失的报告（日报缺 10-10~10-31、12-02；周报缺 W42~W48）。
 * 出刊闸门对「往期」放行（periodEnd < 今天），所以历史日期能直接补。
 * 用法：npm run report:backfill-missing
 */

const MISSING_DAILY: string[] = [];
// 10-10 ~ 10-31
for (let d = 10; d <= 31; d += 1) MISSING_DAILY.push(`2026-10-${String(d).padStart(2, '0')}`);
// 12-02（12-03 当天 18:00 由实时管线生成，不在此列）
MISSING_DAILY.push('2026-12-02');

const MISSING_WEEKS = [42, 43, 44, 45, 46, 47, 48];

async function main() {
  console.log(`📅 补生成缺失日报 ${MISSING_DAILY.length} 天...\n`);
  for (const date of MISSING_DAILY) {
    await generateDailyReport(date);
  }

  console.log('\n📊 补生成缺失周报 W42~W48...\n');
  for (const week of MISSING_WEEKS) {
    await generateWeeklyReport(2026, week);
  }

  console.log('\n✅ 缺失报告补生成完成');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
