/**
 * 出网通道判定。
 *
 * 为什么需要单独一层：undici 不读 HTTP_PROXY/HTTPS_PROXY（curl、浏览器、Python
 * requests 都读），所以「同一个 URL 用 curl 200ms 就回来、跑在脚本里必超时」
 * 这种看起来像玄学的问题，根子是两条不同的出网路径。
 *
 * 2026-12-05 实测（同一台机器、同一时刻）：
 *   - 财新网：直连 8 次只成 1 次，走本地代理 8 次全成
 *   - 发改委、法治日报：直连 0.7s，走代理反而 20s 触发 headersTimeout
 * 说明没有「全局更好的那条路」，只能主用 + 兜底。
 */

/** 代理环境变量，按优先级从高到低。SOURCE_HTTP_PROXY 是本项目专用，用于强制走代理。 */
const PROXY_ENV_KEYS = [
  'SOURCE_HTTP_PROXY',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
] as const;

/**
 * 环境变量视图。
 *
 * 用开放索引签名而不是把几个键写成联合类型：`process.env` 就是这个形状，
 * 写成键联合会让 TS 认为两者「没有共同属性」而拒绝传参（TS2559）。
 * 真正认哪些键由上面 PROXY_ENV_KEYS 的顺序决定。
 */
export type ProxyEnv = Record<string, string | undefined>;

export interface EgressPlan {
  /** 可用的代理地址；没有则 null */
  proxyUrl: string | null;
  /** true = 用 SOURCE_HTTP_PROXY 显式指定，全部请求走代理 */
  forced: boolean;
  /** 人话描述，打日志用 */
  label: string;
}

/**
 * 从环境变量里解析代理配置。
 *
 * 只认 http/https 协议的地址：socks5:// 是常见写法，但 undici 的 ProxyAgent
 * 不直接支持，硬传进去只会在第一个请求时抛一个难懂的错。宁可当作没配，
 * 让它退回直连，也不要让整轮抓取在启动阶段就崩。
 */
export function resolveEgress(env: ProxyEnv): EgressPlan {
  let chosen: string | null = null;
  let forced = false;

  for (const key of PROXY_ENV_KEYS) {
    const raw = (env[key] || '').trim();
    if (!raw) continue;
    if (!/^https?:\/\//i.test(raw)) continue;
    chosen = raw.replace(/\/+$/, '');
    forced = key === 'SOURCE_HTTP_PROXY';
    break;
  }

  if (!chosen) return { proxyUrl: null, forced: false, label: '直连' };
  if (forced) return { proxyUrl: chosen, forced: true, label: `强制代理 ${chosen}` };
  return { proxyUrl: chosen, forced: false, label: `直连为主 / 代理兜底（${chosen}）` };
}
