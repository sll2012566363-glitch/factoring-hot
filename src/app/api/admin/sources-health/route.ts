import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/sources-health —— 信源健康度。
 *
 * 这块以前挂在公开的 /about 页：谁都能看到哪些信源在连续失败。
 * 属于运营内部信息（暴露了抓取链路的薄弱点），现在收到管理后台里，
 * 服务端先过 requireCloudAdmin，再用 service role 读内容库，结果只返回聚合。
 *
 * 「文章数量为 0」不等于失败：有的信源本来就更得慢；判定失败只看
 * last_fetch_status = 'error'，超时判断看 last_fetched_at 是否超过 2 小时。
 */

const STALE_MS = 2 * 60 * 60 * 1000;

type SourceRow = {
  name: string;
  last_fetch_status: string | null;
  last_fetch_new_article_count: number | null;
  consecutive_failures: number | null;
  last_fetched_at: string | null;
};

export async function GET(request: NextRequest) {
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  const { data, error } = await supabaseAdmin
    .from('sources')
    .select('name,last_fetch_status,last_fetch_new_article_count,consecutive_failures,last_fetched_at')
    .eq('active', true);

  if (error) {
    return NextResponse.json({ error: `读取信源失败：${error.message}` }, { status: 502 });
  }

  const rows = (data || []) as SourceRow[];
  const now = Date.now();
  const failed = rows.filter((row) => row.last_fetch_status === 'error');
  const stale = rows.filter(
    (row) => !row.last_fetched_at || now - new Date(row.last_fetched_at).getTime() > STALE_MS
  );
  // 连续失败次数多的排前面：那才是真正需要处理的对象
  failed.sort((a, b) => (b.consecutive_failures || 0) - (a.consecutive_failures || 0));

  return NextResponse.json(
    {
      total: rows.length,
      healthy: rows.length - failed.length,
      failed: failed.length,
      stale: stale.length,
      generatedAt: new Date(now).toISOString(),
      failedSources: failed.slice(0, 30).map((row) => ({
        name: row.name,
        consecutiveFailures: row.consecutive_failures || 1,
        lastFetchedAt: row.last_fetched_at,
        lastStatus: row.last_fetch_status,
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
