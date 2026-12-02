/**
 * 报告出刊时间闸门（统一按北京时间）。
 *
 * 出刊口径：
 *   日报 — 每天 18:00
 *   周报 — 每周日 18:00
 *   月报 — 每月最后一天 18:00
 *
 * 为什么闸门要放在生成函数里，而不是只写在 cron 表达式上：
 * cron 只是入口之一。报告还能从 workflow_dispatch、`npm run report*`、
 * `/api/monthly` 的 POST、以及以后任何新挂的 pipeline 进来。只要有一条路径
 * 在 18:00 前调用生成函数，"今天这一期"就会被提前造出来——而那时当天还有
 * 大半截没发生，用户看到的就是一份残缺的日报。
 *
 * 2026-12-02 实测就是这样：13:04 生成了 12-02 日报，13:05 生成了 2026 年
 * 12 月刊（12 月才过两天）。cron 表达式本身没错，错在没有统一闸门。
 */

/** 出刊时间点（北京时间小时）。 */
export const PUBLISH_HOUR = 18;

const MS_DAY = 86_400_000;

export type ReportKind = 'daily' | 'weekly' | 'monthly';

/** 北京时间"现在"的各个分量。用 UTC 偏移算，避免依赖运行机器的时区。 */
function beijingParts(now = new Date()) {
  const shifted = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return {
    date: shifted.toISOString().slice(0, 10),
    hour: shifted.getUTCHours(),
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    weekday: shifted.getUTCDay(), // 0 = 周日
  };
}

/** 北京时间的今天，YYYY-MM-DD。 */
export function beijingToday(now = new Date()): string {
  return beijingParts(now).date;
}

/** 北京时间当前小时（0–23）。 */
export function beijingHour(now = new Date()): number {
  return beijingParts(now).hour;
}

/** 日期字符串加减天数，返回 YYYY-MM-DD。 */
export function shiftDate(dateStr: string, days: number): string {
  const t = Date.parse(`${dateStr}T00:00:00Z`);
  return new Date(t + days * MS_DAY).toISOString().slice(0, 10);
}

/** 某年某月的最后一天，YYYY-MM-DD。 */
export function monthEnd(year: number, month: number): string {
  // 下个月 0 号 = 本月最后一天
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/**
 * ISO 周对应的周日，YYYY-MM-DD。
 * 与 generate-reports.ts 里 getWeekStartDate 同一套算法（第 1 周含 1 月 4 日），
 * 只是这里用 UTC 运算，不受运行机器时区影响。
 */
export function isoWeekSunday(year: number, week: number): string {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dow = jan4.getUTCDay() || 7; // 周日算 7
  const mondayOfWeek1 = jan4.getTime() - (dow - 1) * MS_DAY;
  const sunday = mondayOfWeek1 + ((week - 1) * 7 + 6) * MS_DAY;
  return new Date(sunday).toISOString().slice(0, 10);
}

/** 某一期的出刊时间点，ISO 字符串（带 +08:00）。periodEnd 即该期的最后一天。 */
export function publishAt(periodEnd: string): string {
  return `${periodEnd}T${String(PUBLISH_HOUR).padStart(2, '0')}:00:00+08:00`;
}

/**
 * 该期是否已到出刊时间。
 *   periodEnd < 今天 → 往期，随时可补生成
 *   periodEnd = 今天 → 要等 18:00
 *   periodEnd > 今天 → 未来期，一律不许出
 */
export function isDue(periodEnd: string, now = new Date()): boolean {
  const today = beijingToday(now);
  if (periodEnd < today) return true;
  if (periodEnd > today) return false;
  return beijingHour(now) >= PUBLISH_HOUR;
}

/** 把 periodEnd 换成一句能直接打日志的说明。 */
export function notDueReason(kind: ReportKind, periodEnd: string): string {
  const label = kind === 'daily' ? '日报' : kind === 'weekly' ? '周报' : '月报';
  const today = beijingToday();
  if (periodEnd > today) {
    return `${label} ${periodEnd} 的统计周期还没结束（今天 ${today}），不能提前出刊`;
  }
  return `${label} ${periodEnd} 的统计周期今天才结束，要到北京时间 ${PUBLISH_HOUR}:00 才出刊`;
}

/**
 * 当前"可以对外展示"的最新一期日期上限：
 * 已过 18:00 就是今天，否则是昨天。
 * API 用它把还没到点的期次挡在门外——即便库里被别的入口写进了脏数据。
 */
export function latestServableDate(now = new Date()): string {
  const today = beijingToday(now);
  return isDue(today, now) ? today : shiftDate(today, -1);
}
