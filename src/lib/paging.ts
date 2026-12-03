/**
 * 分页口径（纯函数）。
 *
 * 单独成文件是因为分页最容易出「看起来对」的错：
 * 页码越界、总数整除时多出一个空页、区间标签写成 26–25。
 * 这些都不会抛异常，只会让管理员翻到一个空表格然后以为数据没了。
 */

export const PAGE_SIZES = [10, 25, 50] as const;

export type PageSize = (typeof PAGE_SIZES)[number];

export const DEFAULT_PAGE_SIZE: PageSize = 25;

/** 页码从 1 开始。第 1 页的 offset 是 0。 */
export function offsetOf(page: number, size: number): number {
  const safePage = Math.max(1, Math.trunc(page) || 1);
  const safeSize = Math.max(1, Math.trunc(size) || 1);
  return (safePage - 1) * safeSize;
}

/**
 * 总页数。空列表也算 1 页——「第 1 / 1 页 · 0 条」比「第 1 / 0 页」好读，
 * 而且省掉调用方到处判断 0 的分支。
 */
export function pageCount(total: number, size: number): number {
  const safeTotal = Math.max(0, Math.trunc(total) || 0);
  const safeSize = Math.max(1, Math.trunc(size) || 1);
  return Math.max(1, Math.ceil(safeTotal / safeSize));
}

/** 把页码夹进合法范围。删掉最后一页的最后一条之后，页码会越界。 */
export function clampPage(page: number, total: number, size: number): number {
  const last = pageCount(total, size);
  const wanted = Math.max(1, Math.trunc(page) || 1);
  return Math.min(wanted, last);
}

/** 当前页覆盖的条目区间，1 起、闭区间。空列表返回 [0, 0]。 */
export function pageWindow(page: number, total: number, size: number): [number, number] {
  if (total <= 0) return [0, 0];
  const safeSize = Math.max(1, Math.trunc(size) || 1);
  const current = clampPage(page, total, size);
  const from = (current - 1) * safeSize + 1;
  const to = Math.min(current * safeSize, total);
  return [from, to];
}

/** 「第 1 / 3 页 · 1–25 / 68 条」。总数靠它显示，不用另外拼。 */
export function describePage(page: number, total: number, size: number): string {
  const current = clampPage(page, total, size);
  const last = pageCount(total, size);
  if (total <= 0) return `第 1 / 1 页 · 共 0 条`;
  const [from, to] = pageWindow(current, total, size);
  return `第 ${current} / ${last} 页 · ${from}–${to} / ${total} 条`;
}

/** 是否还有上一页/下一页。按钮的 disabled 直接用它，避免把判断散在各处。 */
export function hasPrev(page: number, total: number, size: number): boolean {
  return clampPage(page, total, size) > 1;
}

export function hasNext(page: number, total: number, size: number): boolean {
  return clampPage(page, total, size) < pageCount(total, size);
}
