/**
 * API Key 的格式与口径（纯函数，不碰网络也不碰 SDK）。
 *
 * 三条硬规则，写在这里免得实现走偏：
 *  1. **明文只在创建那一刻出现一次**。库里只存 sha256，事后谁也拿不回来——
 *     所以「查看密钥」这种功能本来就做不到，只能重新签发。
 *  2. **哈希算的是完整 key**（含前缀），这样库里按 key_hash 一次唯一索引就能查到，
 *     不需要「先按前缀找候选、再逐个比对」。
 *  3. **格式不合法的 key 一律不查库**，直接判无效：否则随便一段垃圾字符串
 *     都能让你的云库挨一次请求。
 */

import { createHash, randomBytes } from 'node:crypto';

export const KEY_SCHEME = 'bhk';

export type ApiKeyScope = 'read' | 'write';

export const KEY_SCOPES: ApiKeyScope[] = ['read', 'write'];

export const SCOPE_LABELS: Record<ApiKeyScope, string> = {
  read: '读取',
  write: '写入',
};

/** 带 key 的默认额度：顶格 600（与 MIN/MAX 夹取区间一致）。 */
export const DEFAULT_KEY_RATE_LIMIT = 600;

export const MIN_KEY_RATE_LIMIT = 10;
export const MAX_KEY_RATE_LIMIT = 600;

export type GeneratedKey = { key: string; prefix: string; hash: string };

/** 生成一把新 key。randomBytes 可注入，测试里才能有确定结果。 */
export function generateApiKey(random: (size: number) => Buffer = randomBytes): GeneratedKey {
  const prefix = random(4).toString('hex');   // 8 位，够人眼区分，也够写进日志
  const secret = random(16).toString('hex');  // 32 位 = 128 位熵
  const key = `${KEY_SCHEME}_${prefix}_${secret}`;
  return { key, prefix, hash: hashApiKey(key) };
}

export function hashApiKey(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

/**
 * 拆解并校验格式。不合格返回 null —— 调用方据此直接拒绝，不去查库。
 * 大小写不宽容：生成的 key 全是小写十六进制，大写基本是手抄错了。
 */
export function parseApiKey(raw: string | null | undefined): { prefix: string; secret: string } | null {
  if (!raw) return null;
  const match = /^bhk_([0-9a-f]{8})_([0-9a-f]{32})$/.exec(raw.trim());
  if (!match) return null;
  return { prefix: match[1], secret: match[2] };
}

/** 列表里显示成 `bhk_1a2b3c4d_••••••`：能对上号，又不足以被冒用。 */
export function maskApiKey(prefix: string | null | undefined): string {
  const safe = (prefix || '').trim();
  if (!safe) return `${KEY_SCHEME}_••••••••`;
  return `${KEY_SCHEME}_${safe}_••••••`;
}

/** 只保留合法 scope，去重并固定顺序（read 在前），避免同一把 key 显示成两种样子。 */
export function normalizeScopes(raw: readonly string[] | null | undefined): ApiKeyScope[] {
  const picked = new Set<ApiKeyScope>();
  for (const item of raw || []) {
    if (item === 'read' || item === 'write') picked.add(item);
  }
  return KEY_SCOPES.filter((scope) => picked.has(scope));
}

export function describeScopes(scopes: readonly string[] | null | undefined): string {
  const normalized = normalizeScopes(scopes);
  if (normalized.length === 0) return '无权限';
  if (normalized.length === KEY_SCOPES.length) return '读取 + 写入';
  return normalized.map((scope) => SCOPE_LABELS[scope]).join('、');
}

export function hasScope(scopes: readonly string[] | null | undefined, need: ApiKeyScope): boolean {
  return normalizeScopes(scopes).includes(need);
}

/** 单把 key 的额度：没配就用默认，配了就夹进 10–600。 */
export function resolveKeyLimit(raw: number | null | undefined): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_KEY_RATE_LIMIT;
  return Math.min(Math.max(Math.round(value), MIN_KEY_RATE_LIMIT), MAX_KEY_RATE_LIMIT);
}

export type ApiKeyStatus = 'active' | 'revoked';

export function describeKeyStatus(raw: string | null | undefined): { label: string; tone: 'navy' | 'red' } {
  if (raw === 'revoked') return { label: '已吊销', tone: 'red' };
  return { label: '有效', tone: 'navy' };
}

/**
 * 从请求里取调用方带来的 key。
 * 支持 `Authorization: Bearer <key>` 与 `x-api-key: <key>`；
 * 前者优先——写接口一直用的是 Bearer，别让老调用方去改代码。
 */
export function extractPresentedKey(read: (name: string) => string | null): string | null {
  const authorization = read('authorization');
  if (authorization && /^bearer\s+/i.test(authorization)) {
    const value = authorization.replace(/^bearer\s+/i, '').trim();
    if (value) return value;
  }
  const header = read('x-api-key');
  if (header && header.trim()) return header.trim();
  return null;
}
