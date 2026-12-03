import {
  generateDailyReport,
  generateWeeklyReport,
  generateMonthlyReport,
} from './generate-reports';

/**
 * 出刊检查：日报 / 周报 / 月报 到期就生成，未到期自动跳过。
 *
 * 挂在 realtime 管线每一轮之后跑（每 10 分钟一次）。三个生成函数内部都有
 * isDue 闸门（日报 18:00、周报周日 18:00、月报月末 18:00，均北京时间），
 * 未到期时只做一次廉价判断、不发任何 DB 查询，到期才真正出刊。
 *
 * 为什么放进实时管线而不是单靠 cron：
 * GitHub 的 schedule 实测延迟近 10 小时，日报/周报/月报三份 cron 因此长期
 * 不更新（周报卡在 W41、月报每月都 failure）。实时管线有自触发链保证被叫醒，
 * 把出刊挂在它后面，报告就能跟内容一样近实时更新。
 */

function beijingDate(): Date {
  return new Date(Date.now() + 8 * 60 * 60 * 1000);
}

function isoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

async function main() {
  const bj = beijingDate();
  const year = bj.getFullYear();
  const month = bj.getMonth() + 1;
  const week = isoWeekNumber(bj);

  await generateDailyReport();
  await generateWeeklyReport(year, week);
  await generateMonthlyReport(year, month);

  console.log('\n✅ 出刊检查完成（未到期的报告已自动跳过）');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
