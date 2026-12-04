import { NextRequest, NextResponse } from 'next/server';
import { requireCloudAdmin } from '@/lib/admin-guard';
import { adminRateLimit } from '@/lib/admin-rate-limit';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * /api/admin/orphans —— 孤儿稿的查看与归档。
 *
 * 什么是孤儿稿：预筛只处理 pre_filtered IS NULL 的行，但历史上有一批稿件因为
 * 管线中途改版、任务被打断，永远停在 NULL，既不会被判相关也不会被判不相关。
 * 它们一直计入「待复核」的队列数字，于是后台显示的 pending 与实际可处理的量对不上。
 *
 * 处置方式刻意保守：只动「超过 60 天且仍是 NULL」的那些，标成
 *   pre_filtered = false（已判定不收录）+ status = 'rejected'
 * 这样预筛不会再来回扫它们，pending 数字也回到真实值。文章本身不删——万一哪天
 * 需要回溯「当时为什么漏了这条」，行还在。
 */

/** 只处理这么久的积压：新稿件还有被正常处理的机会，不该被归档 */
const ORPHAN_AGE_DAYS = 60;

function cutoffIso(days = ORPHAN_AGE_DAYS): string {
  return new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
}

async function countOrphans() {
  const { count, error } = await supabaseAdmin
    .from('articles')
    .select('id', { count: 'exact', head: true })
    .is('pre_filtered', null)
    .lt('created_at', cutoffIso());
  if (error) return { error: error.message, count: 0 };
  return { count: count ?? 0 };
}

export async function GET(request: NextRequest) {
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  const { error, count } = await countOrphans();
  if (error) return NextResponse.json({ error: `统计孤儿稿失败：${error}` }, { status: 502 });

  return NextResponse.json(
    { count, ageDays: ORPHAN_AGE_DAYS },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: NextRequest) {
  const limited = await adminRateLimit(request, 'admin');
  if (limited) return limited;
  const guard = await requireCloudAdmin(request);
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message, code: guard.code }, { status: guard.status });
  }

  // 先数一遍再改：Supabase 的 update 不返回影响行数（除非带 select），
  // 直接报「改了 N 行」需要自己数，否则只能给个含糊的「已完成」。
  const { error: countError, count } = await countOrphans();
  if (countError) {
    return NextResponse.json({ error: `统计孤儿稿失败：${countError}` }, { status: 502 });
  }
  if (!count) {
    return NextResponse.json(
      { ok: true, archived: 0, message: '没有需要归档的孤儿稿' },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const { error } = await supabaseAdmin
    .from('articles')
    .update({ pre_filtered: false, status: 'rejected' })
    .is('pre_filtered', null)
    .lt('created_at', cutoffIso());

  if (error) return NextResponse.json({ error: `归档失败：${error.message}` }, { status: 502 });

  return NextResponse.json(
    { ok: true, archived: count },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
