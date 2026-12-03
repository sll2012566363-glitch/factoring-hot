import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireInternalApiKey } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/public-api-utils';
import { beijingToday, isDue, latestServableDate, publishAt } from '@/lib/report-schedule';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;
  const searchParams = request.nextUrl.searchParams;

  // 列表模式：往期日报清单，供日报页侧栏切换期次（报告归档并入日报页）。
  if (searchParams.get('list') === '1') {
    const servable = latestServableDate();
    const { data, error } = await supabase
      .from('daily_reports')
      .select('id, report_date, report_title, total_articles, generated_at')
      .lte('report_date', servable)
      .order('report_date', { ascending: false })
      .limit(31);
    if (error) {
      return NextResponse.json({ error: 'Failed to list reports' }, { status: 500 });
    }
    return NextResponse.json(
      { reports: data || [] },
      { headers: { 'Cache-Control': 'public, max-age=120, s-maxage=300' } },
    );
  }

  // 日报每天 18:00（北京时间）出刊。18:00 之前，"今天这一期"根本还没到出刊时间，
  // 所以把可取范围上限压到"已到出刊时间的最近一天"——即便库里因为别的入口
  // 提前写过一份今天的脏数据，也不能端给用户。
  const requestedDate = searchParams.get('date') || beijingToday();
  const servable = latestServableDate();
  const targetDate = requestedDate > servable ? servable : requestedDate;

  // Try to get report for the specific date
  let { data: report, error } = await supabase
    .from('daily_reports')
    .select('*')
    .eq('report_date', targetDate)
    .single();

  // If not found, fall back to the most recent report
  if (error || !report) {
    const { data: latestReport, error: latestError } = await supabase
      .from('daily_reports')
      .select('*')
      .lte('report_date', servable)
      .order('report_date', { ascending: false })
      .limit(1)
      .single();

    if (latestError || !latestReport) {
      return NextResponse.json({ error: 'Report not found' }, { status: 404 });
    }
    report = latestReport;
  }

  const requestedDue = isDue(requestedDate);
  // 是否"给的不是你要的那一期"，要以用户请求的日期为准。
  // 18:00 前请求今天时，targetDate 已被压到昨天，若拿 targetDate 比对会得出 false，
  // 前端就不会提示"当前展示的是上一期"，等于把旧报告伪装成今天。
  const isStale = report.report_date !== requestedDate;

  return NextResponse.json({
    ...report,
    requested_date: requestedDate,
    is_stale: isStale,
    // 前端据此显示"今日日报将于 18:00 出刊，当前为上一期"
    pending_publish_at: requestedDue ? null : publishAt(requestedDate),
  }, {
    headers: { 'Cache-Control': 'public, max-age=120, s-maxage=300' },
  });
}

export async function POST(request: NextRequest) {
  const authError = await requireInternalApiKey(request);
  if (authError) return authError;

  try {
    const body = await request.json();
    const { report_date, sections, total_articles, executive_summary } = body;

    // 出刊闸门（第二道保险）：18:00 之前不接受"今天这一期"的写入。
    if (!report_date || !isDue(report_date)) {
      return NextResponse.json(
        { error: `日报 ${report_date} 尚未到出刊时间（北京时间 18:00）` },
        { status: 409 },
      );
    }

    const { data, error } = await supabase
      .from('daily_reports')
      .upsert({
        id: `daily-${report_date}`,
        report_date,
        sections,
        total_articles,
        executive_summary,
        generated_at: new Date().toISOString()
      }, { onConflict: 'report_date' })
      .select()
      .single();
    
    if (error) throw error;
    
    return NextResponse.json(data);
    
  } catch (error) {
    return NextResponse.json({ error: 'Failed to generate report' }, { status: 500 });
  }
}
