import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { adminRateLimit } from '@/lib/admin-rate-limit';
import { cloudConfig } from '@/lib/cloud-config';
import { describeConnectError, providerPreset } from '@/lib/ai-models';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/ai-models/test —— 用一个很小的请求验证「密钥 + 地址 + 模型名」是否可用。
 *
 * 为什么必须在服务端：
 *   1. 浏览器直连 OpenAI 兼容接口会被 CORS 拦住；
 *   2. 密钥不该出现在前端网络面板或日志里；
 *   3. 401/403 等状态码要翻译成人能看懂的话，这层翻译放在服务端更稳。
 *
 * 两种入参：
 *   - 新模型未入库：直接带 provider / baseUrl / model / apiKey；
 *   - 已入库的模型：只带 id，服务端用调用者自己的 token 调 admin_ai_model_key() 取密钥。
 *     不把明文密钥发回浏览器，避免「点一下测试就泄露一次」。
 *
 * 鉴权只认管理员自己的 access token（requireCloudAdmin），与其它 admin 路由一致。
 */

const TEST_TIMEOUT_MS = 20_000;

type Body = {
  id?: unknown;
  provider?: unknown;
  baseUrl?: unknown;
  model?: unknown;
  apiKey?: unknown;
};

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function POST(request: NextRequest) {
  // 先限流、后鉴权：反过来的话未登录的暴力请求会先打穿身份服务。
  const limited = await adminRateLimit(request, 'admin-test');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const idRaw = body.id;
  const id = typeof idRaw === 'number' ? idRaw : Number.isFinite(Number(idRaw)) && idRaw !== undefined && idRaw !== null && idRaw !== '' ? Number(idRaw) : null;

  let apiKey = str(body.apiKey);
  let baseUrl = str(body.baseUrl);
  let model = str(body.model);
  let provider = str(body.provider);

  // 已入库的模型：缺少的字段从库里补齐，密钥也只从库里取（不信任前端传来的）
  if (id !== null) {
    if (!apiKey) {
      try {
        const res = await fetch(`${cloudConfig.endpoint}/.cloud/database/rest/rpc/admin_ai_model_key`, {
          method: 'POST',
          headers: {
            'x-wb-webapp-access-key': cloudConfig.publishableKey,
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ p_id: id }),
          cache: 'no-store',
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) {
          return NextResponse.json({ error: '读取密钥失败，请确认该模型仍然存在' }, { status: 502 });
        }
        const raw = await res.json().catch(() => null);
        apiKey = typeof raw === 'string' ? raw : Array.isArray(raw) ? String(raw[0] ?? '') : '';
      } catch {
        return NextResponse.json({ error: '暂时无法读取密钥，请稍后重试' }, { status: 502 });
      }
    }

    if (!baseUrl || !model) {
      try {
        const res = await fetch(
          `${cloudConfig.endpoint}/.cloud/database/rest/ai_models?id=eq.${encodeURIComponent(String(id))}&select=provider,base_url,model`,
          {
            headers: {
              'x-wb-webapp-access-key': cloudConfig.publishableKey,
              authorization: `Bearer ${token}`,
            },
            cache: 'no-store',
            signal: AbortSignal.timeout(8_000),
          }
        );
        const rows = (await res.json().catch(() => null)) as
          | { provider?: string; base_url?: string; model?: string }[]
          | null;
        const row = Array.isArray(rows) ? rows[0] : null;
        if (row) {
          baseUrl = baseUrl || row.base_url || '';
          model = model || row.model || '';
          provider = provider || row.provider || '';
        }
      } catch {
        // 补字段失败就用已有值继续，下面会给出更具体的报错
      }
    }
  }

  if (!apiKey) return NextResponse.json({ error: '请填写 API Key' }, { status: 400 });
  if (!baseUrl) {
    baseUrl = providerPreset(provider)?.baseUrl || '';
  }
  if (!baseUrl) return NextResponse.json({ error: '请填写接口地址（base_url）' }, { status: 400 });
  if (!model) return NextResponse.json({ error: '请填写模型名称' }, { status: 400 });

  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const startedAt = Date.now();
  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '回复 OK 两个字母即可。' }],
        max_tokens: 8,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    return NextResponse.json(
      { error: `连不上 ${url}：${message}`.slice(0, 200) },
      { status: 502 }
    );
  }

  const latencyMs = Date.now() - startedAt;
  const text = await upstream.text().catch(() => '');

  if (!upstream.ok) {
    return NextResponse.json(
      { error: describeConnectError(upstream.status, text), status: upstream.status },
      { status: 200 }
    );
  }

  let sample = '';
  try {
    const payload = JSON.parse(text) as { choices?: { message?: { content?: string } }[] };
    sample = (payload.choices?.[0]?.message?.content || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  } catch {
    sample = text.slice(0, 60);
  }

  return NextResponse.json(
    { ok: true, latencyMs, model, sample },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
