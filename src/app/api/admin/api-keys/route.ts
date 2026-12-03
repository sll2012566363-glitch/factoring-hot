import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { cloudConfig } from '@/lib/cloud-config';
import {
  generateApiKey,
  normalizeScopes,
  resolveKeyLimit,
  type ApiKeyScope,
} from '@/lib/api-keys';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/api-keys —— 签发一把新的 API Key。
 *
 * 为什么放在服务端：密钥要用 node:crypto 生成，而后台是客户端组件，import 不了；
 * 更重要的是「明文只出现一次」这件事必须在服务端完成——生成、算哈希、入库，
 * 明文只出现在这一个响应里，之后库里只有 sha256，谁也取不回来。
 *
 * 鉴权两步：
 *   1. requireCloudAdmin 校验调用者确实是管理员（读云库的 profiles 判 role/status）；
 *   2. 转发调用者自己的 token 去调 admin_create_api_key()，函数内部还会用 is_admin()
 *      再判一次。不在服务端伪造管理员身份，避免这条路由本身就变成后门。
 */

const RPC_TIMEOUT_MS = 8_000;

const ERROR_TEXT: Record<string, string> = {
  forbidden: '当前账号没有管理员权限',
  label_required: '用途说明不能为空',
  bad_hash: '密钥哈希不合法',
  duplicate_key: '这批密钥已存在，请重试',
  bad_scope: '权限范围只能选 read 或 write',
};

export async function POST(request: NextRequest) {
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  let body: { label?: unknown; scopes?: unknown; rateLimit?: unknown; note?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label) return NextResponse.json({ error: '请填写这把 key 的用途' }, { status: 400 });

  const scopes: ApiKeyScope[] = normalizeScopes(Array.isArray(body.scopes) ? (body.scopes as string[]) : []);
  if (scopes.length === 0) {
    return NextResponse.json({ error: '至少要选一个权限范围' }, { status: 400 });
  }

  // 空着就用默认额度；填了就夹进 10–600
  const rateLimit =
    body.rateLimit === null || body.rateLimit === undefined || body.rateLimit === ''
      ? null
      : resolveKeyLimit(Number(body.rateLimit));
  const note = typeof body.note === 'string' ? body.note.trim() : '';

  const generated = generateApiKey();

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  let payload: unknown = null;
  try {
    const response = await fetch(`${cloudConfig.endpoint}/.cloud/database/rest/rpc/admin_create_api_key`, {
      method: 'POST',
      headers: {
        'x-wb-webapp-access-key': cloudConfig.publishableKey,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        p_label: label,
        p_prefix: generated.prefix,
        p_hash: generated.hash,
        p_scopes: scopes,
        p_rate_limit: rateLimit,
        p_note: note || null,
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    payload = await response.json().catch(() => null);

    if (!response.ok) {
      const raw = (payload as { message?: string } | null)?.message || '';
      const code = raw.replace(/^DATABASE_[A-Z0-9]+:\s*/, '').trim();
      return NextResponse.json(
        { error: ERROR_TEXT[code] || `签发失败：${code || response.status}` },
        { status: code === 'forbidden' ? 403 : 400 }
      );
    }
  } catch {
    return NextResponse.json({ error: '暂时无法写入密钥库，请稍后重试' }, { status: 502 });
  }

  return NextResponse.json(
    {
      // 返回 bigint 标量：PostgREST 直接给数字，个别版本会包成单元素数组
      id: Number(Array.isArray(payload) ? payload[0] : payload),
      key: generated.key,
      prefix: generated.prefix,
      label,
      scopes,
      rateLimit: rateLimit ?? undefined,
    },
    // 明文密钥绝不能进任何缓存
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
