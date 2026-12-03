import { fetchAiControls, type AiControls, type SwitchablePurpose } from '@/lib/ai-controls';

/**
 * 开关在管线进程间的传递（只在 Node 脚本里用，不进口客户端 bundle）。
 *
 * 跑一轮管线会起几个子进程（预筛、评分…）。如果每个子进程各自去读一次云库，
 * 一轮就是三次 HTTP，而且万一开关在中途被改，父子看到的还不是同一份。
 * 所以由 run-pipeline 读一次、写进环境变量，子进程优先认环境变量；
 * 单独跑某个脚本（npm run score）时才回落到自己读。
 */

export const CONTROL_ENV: Record<SwitchablePurpose, string> = {
  pre_filter: 'AI_CONTROL_PRE_FILTER',
  score: 'AI_CONTROL_SCORE',
};

export const CONTROLS_ENV_KEYS: string[] = Object.values(CONTROL_ENV);

/** 有任一变量被显式设置，就认为父进程已经读过开关。 */
export function controlsFromEnv(): AiControls | null {
  const preFilter = process.env[CONTROL_ENV.pre_filter];
  const score = process.env[CONTROL_ENV.score];
  if (!preFilter && !score) return null;
  return {
    pre_filter: preFilter !== 'off',
    score: score !== 'off',
    source: 'cloud',
    note: '',
    updatedAt: null,
  };
}

export function applyControlsToEnv(controls: AiControls): void {
  process.env[CONTROL_ENV.pre_filter] = controls.pre_filter ? 'on' : 'off';
  process.env[CONTROL_ENV.score] = controls.score ? 'on' : 'off';
}

export async function resolveAiControls(): Promise<AiControls> {
  return controlsFromEnv() ?? (await fetchAiControls());
}
