import { cloudConfig } from '@/lib/cloud-config';

/**
 * AI 调用开关。
 *
 * 后台看得见花销之后，还得有一道刹车：模型哪天开始异常烧钱，不必改环境变量、
 * 不必等下次部署，在面板上关掉某一类调用即可。
 *
 * 开关存在云库（`ai_controls`，三行小表，公开只读），因为云库的 DDL 与 RPC
 * 都能用工具直接管理；内容库（Supabase）的迁移要走人工执行，不适合承载需要即改即生效的配置。
 * 管线在 GitHub Actions 里用 publishableKey 直接读它——publishableKey 是公开值，
 * 读到的也只是「AI 开没开」，没有敏感信息。
 *
 * **失败一律当「开」**：读不到开关时宁可继续用 AI，也不能因为网络抖动把整条管线静默降级。
 */

export type SwitchablePurpose = 'pre_filter' | 'score';

export const SWITCHABLE_PURPOSES: SwitchablePurpose[] = ['pre_filter', 'score'];

export const PURPOSE_LABELS: Record<SwitchablePurpose, string> = {
  pre_filter: '预筛调用',
  score: '评分调用',
};

export type AiControls = {
  pre_filter: boolean;
  score: boolean;
  /** cloud = 读到了云库；fallback = 没读到，按全开处理。 */
  source: 'cloud' | 'fallback';
  note: string;
  updatedAt: string | null;
};

export const ALL_ON: AiControls = {
  pre_filter: true,
  score: true,
  source: 'fallback',
  note: '',
  updatedAt: null,
};

export type ControlRow = {
  purpose: string;
  enabled: boolean | null;
  updated_at: string | null;
};

function isSwitchable(value: string): value is SwitchablePurpose {
  return value === 'pre_filter' || value === 'score';
}

/**
 * 把云库的几行配置折成开关。
 * 缺行、类型不对、值为 null 一律当「开」——开关的意义是主动关机，不是靠缺数据关机。
 */
export function parseControlRows(rows: ControlRow[]): Pick<AiControls, 'pre_filter' | 'score' | 'updatedAt'> {
  let preFilter = true;
  let score = true;
  let updatedAt: string | null = null;

  for (const row of rows) {
    if (!isSwitchable(row.purpose)) continue;
    const enabled = row.enabled !== false;
    if (row.purpose === 'pre_filter') preFilter = enabled;
    else score = enabled;

    // 时间戳要先解析成数字再比：直接比字符串会把非法值留在 updatedAt 上，
    // 之后任何真实时间都比 NaN 小，永远替换不掉。
    const stamp = typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : Number.NaN;
    if (!Number.isFinite(stamp)) continue;
    const current = updatedAt ? Date.parse(updatedAt) : Number.NaN;
    if (!Number.isFinite(current) || stamp > current) updatedAt = row.updated_at;
  }

  return { pre_filter: preFilter, score, updatedAt };
}

export function isPurposeEnabled(controls: AiControls, purpose: SwitchablePurpose): boolean {
  return controls[purpose];
}

/** 关掉的用途列表，用于写进 metrics 与页面提示。 */
export function disabledPurposes(controls: AiControls): SwitchablePurpose[] {
  return SWITCHABLE_PURPOSES.filter((purpose) => !controls[purpose]);
}

const CONTROLS_TIMEOUT_MS = 8000;

/** 脚本与后台共用：直接读云库的公开只读配置表。 */
export async function fetchAiControls(): Promise<AiControls> {
  try {
    const response = await fetch(
      `${cloudConfig.endpoint}/.cloud/database/rest/ai_controls?select=purpose,enabled,updated_at`,
      {
        headers: { 'x-wb-webapp-access-key': cloudConfig.publishableKey },
        cache: 'no-store',
        signal: AbortSignal.timeout(CONTROLS_TIMEOUT_MS),
      }
    );
    if (!response.ok) {
      return { ...ALL_ON, note: `读取开关失败（HTTP ${response.status}），本轮按全部开启处理` };
    }
    const rows = (await response.json().catch(() => null)) as ControlRow[] | null;
    if (!Array.isArray(rows)) {
      return { ...ALL_ON, note: '开关数据格式异常，本轮按全部开启处理' };
    }
    return { ...parseControlRows(rows), source: 'cloud', note: '' };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown';
    return { ...ALL_ON, note: `读取开关失败（${message}），本轮按全部开启处理` };
  }
}
