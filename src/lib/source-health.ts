/**
 * 信源自愈的口径（纯函数，可在 Node 里直接测）。
 *
 * 为什么单独成文件：这套「连续失败几次算坏、坏到什么程度自动停、停了怎么认出来」
 * 的判断同时被三处使用——抓取脚本（决定要不要停）、后台健康接口（决定要不要列出来）、
 * 恢复按钮（决定能不能恢复）。写三遍必然漂移：脚本停了 5 次，接口按 3 次筛选，
 * 就会出现「停用了但后台看不见」这种最难查的问题。
 */

/** 连续失败多少次后自动暂停该源。3 次会因对方站临时抽风误停，10 次太迟。 */
export const AUTO_PAUSE_AFTER_FAILURES = 5;

/** 自动暂停的标记前缀。后台靠它区分「自动暂停」与「人工停用」。 */
export const AUTO_PAUSE_MARKER = '[自动暂停]';

/** 这一轮失败之后要不要把这个源停掉。 */
export function shouldAutoPause(failures: number): boolean {
  return Number.isFinite(failures) && failures >= AUTO_PAUSE_AFTER_FAILURES;
}

/**
 * 写进 `last_fetch_error` 的文本。
 * 自动暂停时带标记前缀，人工停用的源不会有这个前缀——恢复按钮据此设防，
 * 避免把运营手动关掉的源误拉起来。
 */
export function describeSourceError(failures: number, message?: string | null): string {
  const text = (message || 'Unknown fetch error').slice(0, 460);
  if (!shouldAutoPause(failures)) return text;
  return `${AUTO_PAUSE_MARKER} 连续失败 ${failures} 次：${text}`.slice(0, 500);
}

/** 这个源是不是「被系统自动暂停」的（而不是人工停用的）。 */
export function isAutoPaused(active: boolean, lastError: string | null | undefined): boolean {
  if (active) return false;
  return (lastError || '').startsWith(AUTO_PAUSE_MARKER);
}

/** 展示用的错误文本：去掉标记前缀，人看的时候不需要那五个字。 */
export function stripAutoPauseMarker(lastError: string | null | undefined): string {
  const raw = lastError || '';
  const stripped = raw.startsWith(AUTO_PAUSE_MARKER)
    ? raw.slice(AUTO_PAUSE_MARKER.length).trim()
    : raw;
  return stripped.slice(0, 200);
}
