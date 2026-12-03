import { NextRequest, NextResponse } from 'next/server';
import { adminClient, jsonResponse, checkRateLimit } from '@/lib/public-api-utils';
import { deriveAiStatus, type PipelineRunRow } from '@/lib/pipeline-status';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/status
 *
 * 管线与模型健康状态。存在的理由很具体：2026-11-19 起模型的实名认证失效，
 * 打分整轮降级成规则通道，但因为降级被当作正常路径，每个 run 都标 success，
 * 连续两周没有任何人察觉。这个接口把「模型有没有真参与」变成可读的状态。
 *
 * 只暴露结论，不暴露 step_results（里面是内部阶段明细）。
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const { data, error } = await adminClient
    .from('pipeline_runs')
    .select('status, trigger, started_at, finished_at, metrics')
    .order('started_at', { ascending: false })
    .limit(1);

  if (error) {
    return NextResponse.json({ error: 'status unavailable', code: 'db_error' }, { status: 503 });
  }

  const last = (data?.[0] as PipelineRunRow | undefined) || null;
  const ai = deriveAiStatus(last);

  return jsonResponse(
    {
      schemaVersion: '1',
      generatedAt: new Date().toISOString(),
      ai,
      pipeline: {
        trigger: last?.trigger || null,
        stepsOk: last?.metrics?.steps_ok ?? null,
        stepsTotal: last?.metrics?.steps_total ?? null,
        finishedAt: last?.finished_at || null,
      },
    },
    request,
    // 状态查询必须实时，缓存住就失去意义了
    { 'Cache-Control': 'no-store' }
  );
}
