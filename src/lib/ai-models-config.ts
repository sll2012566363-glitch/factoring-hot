import { cloudConfig } from './cloud-config';

/**
 * 管线侧读取「后台 AI 接入」选中的默认模型。
 *
 * 为什么只读 provider / base_url / model，不读密钥：
 *   - 这条通路是公开可读的（和 ai_controls 一样用 publishableKey），
 *     一旦把 api_key 放进来，等于把密钥印在公开接口上；
 *   - 密钥继续留在 GitHub Secrets（LLM_API_KEY），换供应商时同步更新那一条即可。
 *
 * 失败一律不阻断：读不到就返回 null，调用方保留环境变量里的原配置，
 * 绝不能让一次云库抖动把整条管线的模型调用打成「未配置」。
 */

export interface ActiveAiModel {
  provider: string;
  base_url: string;
  model: string;
}

const TIMEOUT_MS = 8000;

export async function fetchActiveAiModel(): Promise<ActiveAiModel | null> {
  try {
    const response = await fetch(
      `${cloudConfig.endpoint}/.cloud/database/rest/rpc/active_ai_model_public`,
      {
        method: 'POST',
        headers: {
          'x-wb-webapp-access-key': cloudConfig.publishableKey,
          'content-type': 'application/json',
        },
        body: '{}',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }
    );
    if (!response.ok) return null;
    const rows = (await response.json().catch(() => null)) as ActiveAiModel[] | null;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row || !row.base_url || !row.model) return null;
    return row;
  } catch {
    return null;
  }
}

/**
 * 把后台选中的模型写进环境变量，子进程（pre-filter / llm-score）启动时读到的就是它。
 * 先把原值打出来，出了问题能一眼看出「是后台配置生效了」还是「一直用的 env」。
 */
export function applyAiModelToEnv(model: ActiveAiModel | null): void {
  if (!model) return;
  const sameUrl = process.env.LLM_API_URL === model.base_url;
  const sameModel = process.env.LLM_MODEL === model.model;
  process.env.LLM_API_URL = model.base_url;
  process.env.LLM_MODEL = model.model;
  process.env.LLM_PROVIDER = model.provider;
  if (!sameUrl || !sameModel) {
    console.log(`🤖 模型配置取自后台 AI 接入：${model.provider} · ${model.model} @ ${model.base_url}`);
  }
}
