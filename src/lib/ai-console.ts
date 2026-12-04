import type { AiUsagePayload } from '@/lib/ai-usage';
import { adminRequest, readAdminError } from '@/lib/admin-fetch';

export type AiUsageResult =
  | { ok: true; payload: AiUsagePayload }
  | { ok: false; status: number; message: string };

/**
 * 读后台 AI 运营数据。
 *
 * 走 `adminRequest` 而不是自己拼 Authorization：服务端只认调用者的云库
 * access token，而那串 token 会被 SDK 在后台轮换——自己缓存一份迟早变废票
 * （详见 lib/admin-fetch.ts 顶部）。
 *
 * `_accessToken` 参数保留只为兼容既有调用点，实际发请求时用的是现取的 token。
 */
export async function fetchAiUsage(_accessToken: string, days: number): Promise<AiUsageResult> {
  const result = await adminRequest(`/api/admin/ai-usage?days=${days}`);
  if (!result.ok) return { ok: false, status: result.status, message: result.message };

  const { response } = result;
  if (!response.ok) {
    return { ok: false, status: response.status, message: await readAdminError(response) };
  }

  const body = (await response.json().catch(() => null)) as AiUsagePayload | null;
  if (!body) return { ok: false, status: response.status, message: '服务端返回的不是合法 JSON' };
  return { ok: true, payload: body };
}
