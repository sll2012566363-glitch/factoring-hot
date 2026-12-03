/**
 * 写接口的内部门禁。
 *
 * 两代密钥并存，这是过渡期的设计：
 *   · env `API_KEY` —— 老的主密钥，管线机器还在用；后台签发好正式 key 后可以从环境变量删掉
 *   · 库里的 `api_keys` —— 可签发多把、可单独吊销、可限定 read/write、可记最后使用时间
 *
 * 默认关闭：既没带有效 key 的写入一律 401。
 *
 * 云库查不通时**拒绝**（503），而不是放行——这和读接口的 fail-open 正好相反：
 * 读接口提额失败最多是「没提上额」，写接口鉴权失败等于「谁都能写」。
 */

import { NextRequest, NextResponse } from 'next/server';
import { hasScope } from './api-keys';
import { lookupApiKey } from './api-key-verify';

function deny(status: number, code: string, message: string): NextResponse {
  return NextResponse.json({ error: message, code }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function requireInternalApiKey(request: NextRequest): Promise<NextResponse | null> {
  const lookup = await lookupApiKey(request);

  switch (lookup.outcome) {
    case 'master':
      return null;

    case 'verified':
      if (hasScope(lookup.scopes, 'write')) return null;
      return deny(403, 'scope_denied', `这把 API Key（${lookup.label || '未命名'}）没有 write 权限，不能调用写接口。`);

    case 'none':
      return deny(401, 'missing_key', '写接口需要 API Key：Authorization: Bearer <key> 或 x-api-key: <key>');

    case 'invalid':
      return deny(401, 'invalid_key_format', 'API Key 格式不对：应为 bhk_<8位前缀>_<32位密钥>。');

    case 'rejected':
      return deny(401, 'key_rejected', 'API Key 无效或已吊销。');

    case 'unavailable':
      // 无法确认身份时不能放行：否则云库一抖，写接口就等于敞开。
      return deny(503, 'auth_unavailable', '暂时无法校验 API Key，请稍后重试。');
  }
}
