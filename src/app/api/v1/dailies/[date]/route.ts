import { NextRequest, NextResponse } from 'next/server';
import { adminClient, jsonResponse, checkRateLimit } from '@/lib/public-api-utils';
import { latestServableDate, publishAt } from '@/lib/report-schedule';
import { originFromHeaders } from '@/lib/agent-config';
import { shapeDaily } from '@/lib/report-shape';

export const dynamic = 'force-dynamic';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * GET /api/v1/dailies/{date}
 *
 * 指定日期（北京时间 YYYY-MM-DD）的日报。不存在的日期明确 404，不做"就近顶替"，
 * 免得 Agent 把上一期当成你要的那一期。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ date: string }> },
) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const { date } = await params;
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return NextResponse.json(
      { error: 'date must be YYYY-MM-DD', code: 'invalid_date' },
      { status: 400 },
    );
  }

  const servable = latestServableDate();
  if (date > servable) {
    return NextResponse.json(
      {
        error: `日报 ${date} 尚未到出刊时间（北京时间 18:00）`,
        code: 'not_published_yet',
        publish_at: publishAt(date),
      },
      { status: 404 },
    );
  }

  const { data, error } = await adminClient
    .from('daily_reports')
    .select('*')
    .eq('report_date', date)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) {
    return NextResponse.json(
      { error: `日报 ${date} 不存在`, code: 'not_found' },
      { status: 404 },
    );
  }

  return jsonResponse(
    {
      schemaVersion: '1',
      report: shapeDaily(data, originFromHeaders(request.headers)),
      generatedAt: new Date().toISOString(),
    },
    request,
  );
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
      'Access-Control-Max-Age': '86400',
    },
  });
}
