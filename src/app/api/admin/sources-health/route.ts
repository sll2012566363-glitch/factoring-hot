import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { adminRateLimit } from '@/lib/admin-rate-limit';
import { AUTO_PAUSE_MARKER, isAutoPaused, stripAutoPauseMarker } from '@/lib/source-health';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * /api/admin/sources-health —— 信源健康度与自动暂停管理。
 *
 * 这块以前挂在公开的 /about 页：谁都能看到哪些信源在连续失败。
 * 属于运营内部信息（暴露了抓取链路的薄弱点），现在收到管理后台里，
 * 服务端先过 requireCloudAdmin，再用 service role 读内容库，结果只返回聚合。
 *
 * 「文章数量为 0」不等于失败：有的信源本来就更得慢；判定失败只看
 * last_fetch_status = 'error'，超时判断看 last_fetched_at 是否超过 2 小时。
 *
 * 自动暂停（GET 里的 pausedSources / POST 的 resume）：
 * 抓取脚本对连续失败达阈值的源会把 active 置 false，并在 last_fetch_error
 * 前面写 [自动暂停]。不新增列是为了不必为了这个功能再跑一次内容库迁移。
 * 恢复只走人工按钮——自动恢复会在对方站时好时坏时来回抖动。
 */

const STALE_MS = 2 * 60 * 60 * 1000;

type SourceRow = {
  id: string;
  name: string;
  active: boolean;
  last_fetch_status: string | null;
  last_fetch_error: string | null;
  last_fetch_new_article_count: number | null;
  consecutive_failures: number | null;
  last_fetched_at: string | null;
};

export async function GET(request: NextRequest) {
  // 先限流、后鉴权：反过来的话未登录的暴力请求会先打穿身份服务。
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  // 不能只查 active=true：自动暂停的源正好是 active=false，只查在采的就看不见它们了。
  const { data, error } = await supabaseAdmin
    .from('sources')
    .select(
      'id,name,active,last_fetch_status,last_fetch_error,last_fetch_new_article_count,consecutive_failures,last_fetched_at'
    );

  if (error) {
    return NextResponse.json({ error: `读取信源失败：${error.message}` }, { status: 502 });
  }

  const all = (data || []) as SourceRow[];
  const active = all.filter((row) => row.active);
  const now = Date.now();
  const failed = active.filter((row) => row.last_fetch_status === 'error');
  const stale = active.filter(
    (row) => !row.last_fetched_at || now - new Date(row.last_fetched_at).getTime() > STALE_MS
  );
  // 连续失败次数多的排前面：那才是真正需要处理的对象
  failed.sort((a, b) => (b.consecutive_failures || 0) - (a.consecutive_failures || 0));
  const paused = all.filter((row) => isAutoPaused(row.active, row.last_fetch_error));

  return NextResponse.json(
    {
      total: active.length,
      healthy: active.length - failed.length,
      failed: failed.length,
      stale: stale.length,
      paused: paused.length,
      generatedAt: new Date(now).toISOString(),
      failedSources: failed.slice(0, 30).map((row) => ({
        id: row.id,
        name: row.name,
        consecutiveFailures: row.consecutive_failures || 1,
        lastFetchedAt: row.last_fetched_at,
        lastStatus: row.last_fetch_status,
        lastError: row.last_fetch_error,
      })),
      pausedSources: paused.slice(0, 30).map((row) => ({
        id: row.id,
        name: row.name,
        consecutiveFailures: row.consecutive_failures || 0,
        lastFetchedAt: row.last_fetched_at,
        lastError: stripAutoPauseMarker(row.last_fetch_error),
      })),
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

/** POST /api/admin/sources-health —— 恢复一个被自动暂停的信源。 */
export async function POST(request: NextRequest) {
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  let body: { action?: unknown; id?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 });
  }

  if (body.action !== 'resume' && body.action !== 'resume-all') {
    return NextResponse.json({ error: '只支持 action=resume / resume-all' }, { status: 400 });
  }

  // 一键恢复：只挑带自动暂停标记的，人工停用的源不会被这一步拉起来。
  // 2026-12-04 一次网络抖动停掉 18 个源，逐个点恢复按钮点不完，才有这个入口。
  if (body.action === 'resume-all') {
    const { data, error } = await supabaseAdmin
      .from('sources')
      .update({ active: true, consecutive_failures: 0, last_fetch_error: null })
      .eq('active', false)
      .like('last_fetch_error', `${AUTO_PAUSE_MARKER}%`)
      .select('id');

    if (error) {
      return NextResponse.json({ error: `批量恢复失败：${error.message}` }, { status: 502 });
    }
    return NextResponse.json(
      { ok: true, resumed: data?.length ?? 0 },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const id = typeof body.id === 'string' ? body.id.trim() : '';
  if (!id) return NextResponse.json({ error: '缺少信源 id' }, { status: 400 });

  // 带上标记前缀作为条件：只允许恢复「被自动暂停」的源，
  // 不去动人工停用的源（那些没有标记）。
  const { data: row, error: readError } = await supabaseAdmin
    .from('sources')
    .select('id,active,last_fetch_error')
    .eq('id', id)
    .maybeSingle();

  if (readError) {
    return NextResponse.json({ error: `读取信源失败：${readError.message}` }, { status: 502 });
  }
  if (!row) return NextResponse.json({ error: '信源不存在' }, { status: 404 });
  if (row.active) return NextResponse.json({ error: '该信源已在采，无需恢复' }, { status: 409 });
  // 上一行已确认 row.active === false，所以这里只需判「有没有自动暂停标记」。
  // 没有标记的说明是人工停用，不该被这个按钮拉起来。
  if (!isAutoPaused(false, row.last_fetch_error)) {
    return NextResponse.json(
      { error: '该信源不是被自动暂停的（可能已人工停用），请到信源配置里处理' },
      { status: 409 }
    );
  }

  const { error } = await supabaseAdmin
    .from('sources')
    .update({ active: true, consecutive_failures: 0, last_fetch_error: null })
    .eq('id', id);

  if (error) {
    return NextResponse.json({ error: `恢复失败：${error.message}` }, { status: 502 });
  }
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
