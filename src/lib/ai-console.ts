import type { AiUsagePayload } from '@/lib/ai-usage';

export type AiUsageResult =
  | { ok: true; payload: AiUsagePayload }
  | { ok: false; status: number; message: string };

/**
 * 读后台 AI 运营数据。
 *
 * 把 access token 原样带给服务端路由 —— 服务端拿它去云库问「你是谁」，
 * 浏览器这边不参与任何权限判断（前端隐藏只是体验层）。
 */
export async function fetchAiUsage(accessToken: string, days: number): Promise<AiUsageResult> {
  let response: Response;
  try {
    response = await fetch(`/api/admin/ai-usage?days=${days}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: 'no-store',
    });
  } catch {
    return { ok: false, status: 0, message: '网络异常，未能读取 AI 运营数据' };
  }

  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) {
    return { ok: false, status: response.status, message: body?.error || `读取失败（HTTP ${response.status}）` };
  }
  return { ok: true, payload: body as unknown as AiUsagePayload };
}
