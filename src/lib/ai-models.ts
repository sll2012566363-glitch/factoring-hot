/**
 * AI 模型接入的唯一口径来源。
 *
 * 后台「AI 接入」面板、连接测试、管线读取配置都用这里的预设，
 * 避免供应商地址/模型名在几处各写一份、改一处漏一处。
 *
 * 只收录「OpenAI 兼容协议」的服务商——它们都能用同一套
 * `POST {base_url}/chat/completions` + `Authorization: Bearer <key>` 调用，
 * 这也是后台对接的唯一协议形态。
 */

export type AiProviderId = 'deepseek' | 'openai' | 'moonshot' | 'zhipu' | 'custom';

export interface AiProviderPreset {
  id: AiProviderId;
  label: string;
  /** 默认 base_url；custom 为空，由管理员自己填 */
  baseUrl: string;
  /** 该服务商常用模型名，仅作下拉建议，允许手填 */
  models: string[];
}

export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: '深度求索 DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini'],
  },
  {
    id: 'moonshot',
    label: '月之暗面 Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0905-preview'],
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    baseUrl: '',
    models: [],
  },
];

export function providerPreset(id: string): AiProviderPreset | undefined {
  return AI_PROVIDERS.find((item) => item.id === id);
}

/** 把服务商 id 折成中文名；未知 id 原样返回，避免界面出现空白。 */
export function providerLabel(id: string): string {
  return providerPreset(id)?.label || id || '自定义';
}

/** 云库 ai_models 的客户端可见字段（不含 api_key，库里也只授了这些列）。 */
export interface AiModelRow {
  id: number;
  label: string;
  provider: string;
  base_url: string;
  model: string;
  api_key_hint: string | null;
  is_active: boolean;
  is_default: boolean;
  note: string | null;
  created_at: string;
  updated_at: string;
}

/** 密钥脱敏展示：只露后 4 位。 */
export function maskSecret(hint: string | null | undefined): string {
  return hint ? `••••••${hint}` : '未设置';
}

/** 测试连接失败时，把常见错误翻译成能指导操作的话。 */
export function describeConnectError(status: number, raw: string): string {
  const text = raw.trim();
  if (status === 401 || status === 403) return '密钥无效或没有权限（401/403），请检查 API Key 是否正确';
  if (status === 404) return '接口地址不对（404），请确认 base_url 是否包含 /v1 这类路径前缀';
  if (status === 429) return '触发服务商限流（429），稍后再试或检查账户额度';
  if (status === 400) return `请求被拒绝（400）：${text.slice(0, 160) || '模型名或参数不被支持'}`;
  if (status >= 500) return `服务商返回 ${status}，通常是对方服务异常，稍后重试`;
  return text ? `${status}：${text.slice(0, 160)}` : `连接失败（${status}）`;
}
