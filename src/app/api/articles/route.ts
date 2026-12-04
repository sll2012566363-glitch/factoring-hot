import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireInternalApiKey } from '@/lib/api-auth';
import { checkRateLimit } from '@/lib/public-api-utils';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

/** 写操作鉴权：必须配置 API_KEY 且请求携带正确 key（默认 closed） */
export async function GET(request: NextRequest) {
  const rateBlocked = await checkRateLimit(request);
  if (rateBlocked) return rateBlocked;
  const searchParams = request.nextUrl.searchParams;
  const date = searchParams.get('date');
  const category = searchParams.get('category');
  const limitRaw = parseInt(searchParams.get('limit') || '40');
  const offsetRaw = parseInt(searchParams.get('offset') || '0');
  const limit = Math.min(Math.max(Number.isNaN(limitRaw) ? 40 : limitRaw, 1), 100);
  const offset = Math.max(Number.isNaN(offsetRaw) ? 0 : offsetRaw, 0);
  
  // 列表不返回 content_html（单条可达 30KB+，500 条能把响应撑到数 MB），
  // 所以这里连查都不查它——原来 select 了再 `content_html: undefined` 丢掉，
  // 等于让数据库白搬几 MB 数据过来，单次请求要 3~8 秒。
  // content 仍保留：卡片摘要降级要用，返回前会截到 300 字。
  let query = supabase
    .from('articles')
    .select(
      'id, title, link, excerpt, content, source_name, category, score, pub_date, ai_reason, scoring_method, score_dimensions, cover_image, created_at',
      { count: 'exact' }
    )
    // pre-filter.ts（hourly pipeline 2/5步）判不相关的文章排除展示——
    // 之前这个字段判了但没人读，白判了
    .eq('pre_filtered', true)
    .eq('status', 'selected')
    .eq('is_selected', true)
    // 正文质量改由库里的 content_quality 判（pipeline 已算好），
    // 不再把 500 篇正文拉回应用层跑正则——那是这个接口最贵的一段。
    .eq('content_quality', 'full')
    // 全部动态是实时资料库，发布时间应优先于评分。
    .order('pub_date', { ascending: false })
    .order('score', { ascending: false })
    // 分页交给数据库，别取 500 条再在内存里切片
    .range(offset, offset + limit - 1);
  
  if (date) {
    query = query.gte('pub_date', date).lte('pub_date', date + 'T23:59:59');
  }
  
  if (category) {
    query = query.eq('category', category);
  }
  
  const { data: articles, error, count } = await query;

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const slim = (articles || []).map((a) => ({
    ...a,
    content: a.content ? a.content.substring(0, 300) : a.content,
  }));

  return NextResponse.json({
    articles: slim,
    // count 现在是真的在全量上算的，而且是库里算的；
    // 原来取 500 条后用数组长度当 total，超过 500 就永远显示 500。
    total: count ?? slim.length,
    date: date || 'all',
  });
}

export async function POST(request: NextRequest) {
  const authError = await requireInternalApiKey(request);
  if (authError) return authError;

  try {
    const body = await request.json();
    const { action, articleIds, score, category, eventId } = body;

    if (!articleIds || !Array.isArray(articleIds)) {
      return NextResponse.json({ error: 'articleIds must be an array' }, { status: 400 });
    }
    
    if (action === 'update_scores') {
      const { error } = await supabase
        .from('articles')
        .update({
          score,
          scored_at: new Date().toISOString()
        })
        .in('id', articleIds);
      
      if (error) throw error;
      
      return NextResponse.json({ success: true });
    }
    
    if (action === 'assign_event') {
      const { error } = await supabase
        .from('articles')
        .update({ event_id: eventId })
        .in('id', articleIds);
      
      if (error) throw error;
      
      return NextResponse.json({ success: true });
    }
    
    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    
  } catch (error) {
    return NextResponse.json({ error: 'Operation failed' }, { status: 500 });
  }
}
