/**
 * 信源自愈的口径（纯函数，可在 Node 里直接测）。
 *
 * 为什么单独成文件：这套「连续失败几次算坏、坏到什么程度自动停、停了怎么认出来、
 * 停了多久该再试一次」的判断同时被三处使用——抓取脚本（决定要不要停）、
 * 后台健康接口（决定要不要列出来）、恢复按钮（决定能不能恢复）。写三遍必然漂移：
 * 脚本停了 5 次，接口按 3 次筛选，就会出现「停用了但后台看不见」这种最难查的问题。
 *
 * 2026-12-04 的教训（18 个政府类信源被集体停掉）：
 * 原来的口径把「连不上」和「解析不出来」当成同一件事，都数 5 次就停。
 * 但这两类失败的成因完全不同——连不上多半是网络瞬断（DNS 抖动、连接被重置、
 * 对方站临时抽风），过几分钟自己就好了；解析不出来则是对方改版，重试一万次也没用。
 * 用同一个阈值的结果是：18 个站因为一次网络抖动被永久停用，本站「前沿监管」
 * 栏目直接断掉三分之一的信源。
 *
 * 现在的口径分三层：
 *   1. 分类：连接层（多半可自愈，阈值 12）／内容层（多半是真坏了，阈值 5）。
 *   2. 半开：停掉的源不是永远不碰，按指数退避（1h→2h→4h→8h→24h）定期放行一次
 *      试探。成功即自动恢复，失败则退避翻倍，封顶 24 小时——坏站一天最多被打扰一次。
 *   3. 人工：后台仍保留按钮，可以立即恢复单个或全部被自动暂停的源。
 */

/** 内容层（解析不出内容、404 之类）连续失败多少次后自动暂停。 */
export const AUTO_PAUSE_AFTER_FAILURES = 5;

/**
 * 连接层（DNS/连接重置/TLS/超时）连续失败多少次后自动暂停。
 *
 * 比内容层宽松得多：这类失败本来就该由重试吃掉，能连着失败 12 次（约 2 小时）
 * 才算这条线路真出问题。放宽它不会放大噪声，因为失败的源本来就抓不到内容。
 */
export const AUTO_PAUSE_AFTER_CONNECTION_FAILURES = 12;

/** 自动暂停的标记前缀。后台靠它区分「自动暂停」与「人工停用」。 */
export const AUTO_PAUSE_MARKER = '[自动暂停]';

/** 失败属于哪一层。 */
export type FetchFailureKind = 'connection' | 'content';

/**
 * 常见的连接层错误码。这些在 Node/undici 里表现为 `TypeError: fetch failed`，
 * 真正的原因藏在 error.cause.code 里——所以抓取脚本必须把 cause 带出来，
 * 否则日志上只剩「fetch failed」五个字，什么也判断不了。
 */
const CONNECTION_ERROR_CODES = [
  'ENOTFOUND', // DNS 查不到
  'EAI_AGAIN', // DNS 临时失败
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CLOSED',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
];

/**
 * 判断一次失败是连接层还是内容层。
 *
 * 判据取的是「重试有没有意义」：连接层重试有意义，内容层没有。
 * HTTP 5xx 归连接层（服务端临时故障，等一会儿再来），4xx 归内容层（地址废了）。
 */
export function classifyFetchFailure(message?: string | null): FetchFailureKind {
  const text = (message || '').toUpperCase();
  if (!text) return 'content';

  if (CONNECTION_ERROR_CODES.some((code) => text.includes(code))) return 'connection';
  // undici 对网络层失败统一抛 TypeError: fetch failed，cause 会在抓取侧拼进来。
  if (text.includes('FETCH FAILED')) return 'connection';
  // AbortSignal.timeout() 触发的超时。
  if (text.includes('ABORTED DUE TO TIMEOUT') || text.includes('TIMEOUT')) return 'connection';
  if (text.includes('SOCKET HANG UP')) return 'connection';
  // 5xx：对方服务端的问题，过一阵可能就好。
  if (/\bHTTP\s*5\d\d\b/.test(text)) return 'connection';

  return 'content';
}

/** 这一层对应的暂停阈值。 */
export function autoPauseThreshold(kind: FetchFailureKind = 'content'): number {
  return kind === 'connection' ? AUTO_PAUSE_AFTER_CONNECTION_FAILURES : AUTO_PAUSE_AFTER_FAILURES;
}

/** 这一轮失败之后要不要把这个源停掉。 */
export function shouldAutoPause(failures: number, kind: FetchFailureKind = 'content'): boolean {
  if (!Number.isFinite(failures)) return false;
  return failures >= autoPauseThreshold(kind);
}

/**
 * 停掉之后的试探间隔（毫秒），按指数退避。
 *
 * 已经停了之后再失败一次，退避翻倍：1h → 2h → 4h → 8h → 24h 封顶。
 * 这样坏站一天最多被打扰一次，好站最迟 1 小时后就能自己回来。
 */
const PROBE_DELAY_HOURS = [1, 2, 4, 8, 24];

export function probeDelayMs(failures: number, kind: FetchFailureKind = 'connection'): number {
  const threshold = autoPauseThreshold(kind);
  const raw = Number.isFinite(failures) ? failures : threshold;
  const step = Math.max(0, Math.floor(raw - threshold));
  const hours = PROBE_DELAY_HOURS[Math.min(PROBE_DELAY_HOURS.length - 1, step)];
  return hours * 60 * 60 * 1000;
}

/**
 * 这个被停掉的源，现在该不该放行试探。
 *
 * 没有暂停时刻（老数据、字段缺失）就当作该试——宁可多试一次，也不要一直不动。
 */
export function isProbeDue(
  failures: number,
  pausedAt: string | null | undefined,
  kind: FetchFailureKind = 'connection',
  now: number = Date.now()
): boolean {
  const at = pausedAt ? Date.parse(pausedAt) : Number.NaN;
  if (!Number.isFinite(at)) return true;
  return now - at >= probeDelayMs(failures, kind);
}

/**
 * 写进 `last_fetch_error` 的文本。
 *
 * 自动暂停时带标记前缀，人工停用的源不会有这个前缀——恢复按钮据此设防，
 * 避免把运营手动关掉的源误拉起来。
 */
export function describeSourceError(
  failures: number,
  message?: string | null,
  kind?: FetchFailureKind
): string {
  const text = (message || 'Unknown fetch error').slice(0, 460);
  const resolved = kind || classifyFetchFailure(text);
  if (!shouldAutoPause(failures, resolved)) return text;
  const layer = resolved === 'connection' ? '连接层' : '内容层';
  return `${AUTO_PAUSE_MARKER} 连续失败 ${failures} 次（${layer}）：${text}`.slice(0, 500);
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
