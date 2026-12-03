/**
 * 从请求里认出「这是谁」：匿名 / env 主密钥 / 库里的某把 key。
 *
 * 只用 fetch 读云库，不引 Supabase SDK —— 限流器要 import 这个模块，
 * 而限流器是能被单元测试直接跑的（SDK 会在模块加载时因为缺 env 崩掉）。
 *
 * 失败语义分得很细，因为两类场景要的方向相反：
 *   · 读接口提额：云库查不通就退回匿名（fail-open），不能让一次抖动把所有人拦死；
 *   · 写接口鉴权：云库查不通就拒绝（fail-closed），宁可停摆也不能放行未授权写入。
 * 所以这里只报事实（unavailable），怎么处置由调用方决定。
 */

import { timingSafeEqual } from 'node:crypto';
import { NextRequest } from 'next/server';
import { cloudConfig } from './cloud-config';
import {
  extractPresentedKey,
  hashApiKey,
  parseApiKey,
  resolveKeyLimit,
  type ApiKeyScope,
} from './api-keys';

export type KeyLookup =
  /** 请求没带 key —— 匿名调用，按 IP 限流。 */
  | { outcome: 'none' }
  /** 带的是 env API_KEY（过渡期主密钥）。 */
  | { outcome: 'master' }
  /** 格式就不对，没查库。 */
  | { outcome: 'invalid' }
  /** 格式对，但库里没有或已吊销。 */
  | { outcome: 'rejected' }
  /** 云库查不通（超时/网络/服务端错误）。 */
  | { outcome: 'unavailable' }
  | { outcome: 'verified'; id: number; label: string; scopes: ApiKeyScope[]; limit: number | null };

const VERIFY_TIMEOUT_MS = 1_500;

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function normalizeScopes(raw: unknown): ApiKeyScope[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const picked: ApiKeyScope[] = [];
  for (const item of list) {
    const value = String(item).trim();
    if ((value === 'read' || value === 'write') && !picked.includes(value)) picked.push(value);
  }
  return picked;
}

/** 调验证端点。查不通/超时返回 null，代表「说不准」，不是「没有」。 */
async function verifyHash(
  hash: string,
  fetchImpl: typeof fetch
): Promise<{ id: number; label: string; scopes: ApiKeyScope[]; rate_limit: number | null }[] | null> {
  try {
    const response = await fetchImpl(`${cloudConfig.endpoint}/.cloud/database/rest/rpc/verify_api_key`, {
      method: 'POST',
      headers: {
        'x-wb-webapp-access-key': cloudConfig.publishableKey,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ p_hash: hash }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data)) return null;
    return data as { id: number; label: string; scopes: ApiKeyScope[]; rate_limit: number | null }[];
  } catch {
    return null;
  }
}

/**
 * 认身份。fetch 与 env 可注入，测试里不必真的出网。
 * 注意：这里**不做**权限判断（该不该允许 read/write）——那是调用方的事。
 */
export async function lookupApiKey(
  request: NextRequest,
  opts: { fetchImpl?: typeof fetch; env?: Record<string, string | undefined> } = {}
): Promise<KeyLookup> {
  const presented = extractPresentedKey((name) => request.headers.get(name));
  if (!presented) return { outcome: 'none' };

  // env 主密钥先比：过渡期它要能继续干写接口的活，包括那些还在带 Bearer 的老机器
  const master = (opts.env ?? process.env).API_KEY;
  if (master && safeEqual(master, presented)) return { outcome: 'master' };

  // 云站点网关会在带 sharecode 的请求里往 x-api-key / authorization 覆盖注入 sharecode，
  // 而 sharecode 不是 bhk_ 前缀。这里把「非 bhk_ 前缀」的 header 值一律当「没带 key」，
  // 否则带分享码访问时 sharecode 会被误判成格式错误的 API Key，导致 API / feed / 图片
  // 代理全线 401。用户真带 bhk_ 开头但格式错的 key，仍会落到下面的 invalid 分支给提示。
  if (!presented.startsWith('bhk_')) return { outcome: 'none' };

  const parsed = parseApiKey(presented);
  if (!parsed) return { outcome: 'invalid' };

  const rows = await verifyHash(hashApiKey(presented), opts.fetchImpl ?? fetch);
  if (rows === null) return { outcome: 'unavailable' };
  if (rows.length === 0) return { outcome: 'rejected' };

  const row = rows[0];
  return {
    outcome: 'verified',
    id: Number(row.id),
    label: String(row.label ?? ''),
    scopes: normalizeScopes(row.scopes),
    limit: row.rate_limit === null || row.rate_limit === undefined ? null : Number(row.rate_limit),
  };
}

/** 「你是谁」用哪个桶计数：匿名按 IP，主密钥与具名 key 各自一个桶。 */
export function callerBucket(lookup: KeyLookup, ip: string): { identity: string; limit: number | null } {
  if (lookup.outcome === 'master') return { identity: 'master', limit: resolveKeyLimit(null) };
  if (lookup.outcome === 'verified') {
    return { identity: `key-${lookup.id}`, limit: resolveKeyLimit(lookup.limit) };
  }
  return { identity: ip, limit: null };
}
