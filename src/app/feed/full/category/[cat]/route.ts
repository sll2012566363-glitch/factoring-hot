import { NextRequest, NextResponse } from 'next/server';
import { CATEGORY_LABELS } from '@/lib/agent-config';
import { buildArticlesFeed } from '@/lib/rss-feeds';

export const dynamic = 'force-dynamic';

/**
 * GET /feed/full/category/{id}.xml
 *
 * 单栏目全文订阅。条目正文放在 content:encoded 里。
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ cat: string }> }
) {
  const { cat: rawCat } = await params;
  const cat = rawCat.replace(/\.xml$/, '');

  if (!(cat in CATEGORY_LABELS)) {
    return NextResponse.json(
      { error: `Invalid category. Must be one of: ${Object.keys(CATEGORY_LABELS).join(', ')}` },
      { status: 404 }
    );
  }

  return buildArticlesFeed(request, {
    mode: 'selected',
    withFullText: true,
    days: 60,
    max: 30,
    title: `${CATEGORY_LABELS[cat]}全文`,
    description: `保理与供应链金融「${CATEGORY_LABELS[cat]}」栏目精选（含全文）`,
    path: `/feed/full/category/${cat}.xml`,
    category: cat,
  });
}
