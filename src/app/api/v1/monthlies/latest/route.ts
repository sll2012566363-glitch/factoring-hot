import { NextRequest, NextResponse } from 'next/server';
import { adminClient, jsonResponse, checkRateLimit } from '@/lib/public-api-utils';
import { isDue, monthEnd } from '@/lib/report-schedule';
import { originFromHeaders } from '@/lib/agent-config';
import { shapeMonthly } from '@/lib/report-shape';

export const dynamic = 'force-dynamic';

/**
 * GET /api/v1/monthlies/latest
 *
 * 最新一期月报（每月最后一天 18:00 北京时间出刊）。
 */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;

  const { data, error } = await adminClient
    .from('monthly_reports')
    .select('*')
    .order('year', { ascending: false })
    .order('month', { ascending: false })
    .limit(8);

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const published = (data || []).filter((r: any) => isDue(monthEnd(r.year, r.month)));
  if (published.length === 0) {
    return NextResponse.json(
      { error: 'No monthly report published yet', code: 'not_found' },
      { status: 404 },
    );
  }

  const latest = published[0];
  return jsonResponse(
    {
      schemaVersion: '1',
      report: shapeMonthly(latest, originFromHeaders(request.headers)),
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
