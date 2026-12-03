import { NextRequest, NextResponse } from 'next/server';
import { adminRateLimit } from '@/lib/admin-rate-limit';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/api-keys —— 已下线（410 Gone）。
 *
 * 为什么下线：这把「签发对外调用密钥」的能力从来没有使用方（后台 UI 早已摘除），
 * 但路由、表和三个 RPC 都还挂着，等于留了一个无人看守的入口——
 * `admin_create_api_key` 至今仍能被调用，签发出一把能读全站数据的密钥。
 * 没有使用方的能力不该长期在线。
 *
 * 为什么是 410 而不是直接删文件：410 明确表示「这个能力存在过、以后不会再有」，
 * 比 404 更准确，也让误用这个地址的人知道要改代码而不是重试。
 *
 * 底层 `api_keys` 表与 `verify_api_key` 暂时保留：`src/lib/rate-limit.ts` 的
 * `lookupApiKey()` 还在用 verify_api_key 判断「请求是否带了 key」。
 * 等观察期内确认无任何调用方（也没有存量 key 在用），再单独 drop 表与另外
 * 两个管理函数（admin_api_keys / admin_create_api_key / admin_revoke_api_key）。
 */
export async function POST(request: NextRequest) {
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;

  return NextResponse.json(
    {
      error: '签发 API Key 的功能已下线。站内数据请通过 /api/v1/* 公开接口获取。',
      code: 'api_keys_retired',
      retiredAt: '2026-12-03',
    },
    { status: 410, headers: { 'Cache-Control': 'no-store' } }
  );
}
