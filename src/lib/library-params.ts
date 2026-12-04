/**
 * 资料库（/all）URL 参数规则。
 *
 * 单独抽出来有两个原因：
 *   1. 顶部搜索框要能跳 `?q=`，页面又要把它读回来，两边必须用同一套解释；
 *   2. 这段是纯函数，可以脱离 React 直接测——写在页面里就只能靠点页面验证。
 */

/** 分类白名单，与页面上五个栏目一一对应。 */
export const LIBRARY_SECTIONS = [
  'frontier',
  'industry_model',
  'regulatory',
  'dispute',
  'normative',
] as const;

export type LibrarySection = (typeof LIBRARY_SECTIONS)[number];

export function isLibrarySection(value: unknown): value is LibrarySection {
  return typeof value === 'string' && (LIBRARY_SECTIONS as readonly string[]).includes(value);
}

/** 白名单外的分类一律当作「全部」，手改 URL 不会得到空结果页。 */
export function readSection(raw: string | null | undefined): LibrarySection | null {
  return isLibrarySection(raw) ? raw : null;
}

/** 页码只认大于 1 的整数；1、0、负数、小数、乱写的一律回到第一页。 */
export function readPage(raw: string | null | undefined): number {
  if (!raw) return 1;
  const value = Number(raw);
  return Number.isInteger(value) && value > 1 ? value : 1;
}

/** 搜索词去掉首尾空白，超长截断，避免有人拿超长串打查询。 */
export const MAX_QUERY_LENGTH = 80;

export function readQuery(raw: string | null | undefined): string {
  return (raw || '').trim().slice(0, MAX_QUERY_LENGTH);
}

/**
 * 把当前筛选写回查询串：只动 q / category / page 三个键，
 * 其余参数（比如站点的 `sharecode`）原样保留——整个覆盖会把人踢出分享会话。
 */
export function applyLibraryParams(current: URLSearchParams, state: {
  query?: string;
  section?: string | null;
  page?: number;
}): URLSearchParams {
  const params = new URLSearchParams(current);
  const next: Record<string, string> = {
    q: readQuery(state.query),
    category: state.section || '',
    page: state.page && state.page > 1 ? String(state.page) : '',
  };
  for (const [key, value] of Object.entries(next)) {
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}
