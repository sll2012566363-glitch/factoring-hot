import { createClient } from '@supabase/supabase-js';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import type { Metadata } from 'next';
import { fetchArticleContent } from '@/lib/article-content';
import { assessContentQuality, contentQualityFields } from '@/lib/content-quality';
import { formatRelativeTime, formatDateSafe } from '@/lib/date-utils';
import AppShell from '@/components/AppShell';
import AiBrief from '@/components/AiBrief';
import ViewTracker from '@/components/article/ViewTracker';
import ArticleActions from '@/components/article/ArticleActions';
import { TIER_LABELS, tierName, toTierScore } from '@/lib/score-tier';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';
import { isForeignSource, needsTranslation, splitOriginalTitle } from '@/lib/i18n';
import { fetchRelatedArticles } from '@/lib/related-articles';
import { DEFAULT_ORIGIN } from '@/lib/agent-config';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const SECTION_NAMES: Record<string, string> = {
  frontier: '前沿解读',
  industry_model: '行业前沿模式',
  regulatory: '前沿监管新闻',
  dispute: '前沿争议解决',
  normative: '前沿规范文件',
};

/** 从正文中提取摘要：取前2个完整句子 */
function extractExcerptFromContent(content: string): string {
  if (!content) return '';
  const sentences: string[] = [];
  const parts = content.split(/(?<=[。！？])/);
  let total = 0;
  for (const part of parts) {
    const s = part.trim();
    if (s.length < 3) continue;
    sentences.push(s);
    total += s.length;
    if (sentences.length >= 2 && total >= 40) break;
    if (total >= 300) break;
  }
  if (sentences.length === 0) return content.substring(0, 200);
  return sentences.join('');
}

interface PageProps {
  params: Promise<{ id: string }>;
}

/** 同一请求内 generateMetadata 与页面组件共享查询结果 */
const getArticle = cache(async (id: string) => {
  const { data, error } = await supabase
    .from('articles')
    .select('*')
    .eq('id', id)
    .eq('pre_filtered', true)
    // 只发布终审通过的文章；待复核（pending）留在后台队列，前台一律 404。
    .eq('status', 'selected')
    .eq('is_selected', true)
    .eq('content_quality', 'full')
    .single();
  return error ? null : data;
});

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  const article = await getArticle(id);
  // 在这里就判定不存在并抛 notFound()：body 开始流式输出后再调就改不了响应码，
  // 页面会显示"页面不存在"但 HTTP 状态是 200（软 404，对抓取不友好）。
  if (!article) notFound();
  const description = cleanExcerpt(article.excerpt || article.content || '').substring(0, 120);
  const cover = (article as any).cover_image || undefined;
  // 标题只给正文标题，站点名由 layout 的 template 拼接——自己再拼一遍会重复。
  return {
    title: article.title,
    description,
    alternates: { canonical: `/article/${id}` },
    openGraph: {
      title: article.title,
      description,
      type: 'article',
      url: `/article/${id}`,
      publishedTime: (article as any).pub_date || undefined,
      ...(cover ? { images: [{ url: cover }] } : {}),
    },
  };
}

export default async function ArticleDetailPage({ params }: PageProps) {
  const { id } = await params;
  const article = await getArticle(id);

  if (!article) {
    notFound();
  }

  // ── 正文HTML：优先用已存储的content_html，否则实时抓取 ──
  let contentHtml = (article as any).content_html || null;
  let content = article.content;
  let coverImage = (article as any).cover_image || null;

  const needsFetch = !contentHtml && (!content || content.length < 50
    || (content.length < 3000 && !/[。！？）》"']\s*$/.test(content.trim())));

  const foreignArticle = isForeignSource((article as any).source_id);

  if (needsFetch) {
    const live = await fetchArticleContent(article.link);
    if (live) {
      contentHtml = live.html;
      content = live.text;
      if (!coverImage && live.coverImage) coverImage = live.coverImage;
      // 外文源不落库：这里存下去的是未翻译的英文原文，一旦写进 content，
      // enrich 就再也不会把它捡回来翻（它只处理 content 为空的文章）。
      // 宁可每次访问多抓一次，也不能把一篇 FCI 稿件永久钉死在英文状态。
      if (!foreignArticle) {
        const storedText = live.text.substring(0, 5000);
        const updatePayload: Record<string, any> = {
          content: storedText,
          content_html: live.html,
          ...contentQualityFields({ content: storedText, content_html: live.html }),
        };
        if (coverImage) updatePayload.cover_image = coverImage;
        await supabase.from('articles').update(updatePayload).eq('id', article.id);
      }
    }
  }

  // 双语正文里第一段是「原文标题」标记块，取出来放到 h1 下面当副行，正文里去掉。
  // 已落库的双语稿走这条路；尚未 enrich 的外文稿退化为拿原标题兜着。
  const { originalTitle: storedOriginalTitle, body: contentBody } = splitOriginalTitle(contentHtml);
  const EnglishTitle = storedOriginalTitle
    || (foreignArticle && needsTranslation(article.title) ? article.title : null);
  const contentQuality = assessContentQuality({ content, content_html: contentHtml });
  const isFullContent = contentQuality.tier === 'full';

  // ── 摘要：三层优先级 ──
  // 全文已收录时不再单独出导语，否则 Lead 与正文首段重复；AI 摘要例外（它是提炼而非摘抄）
  let excerpt = '';
  if (article.scoring_method === 'llm' && article.excerpt && article.excerpt.length > 10) {
    excerpt = cleanExcerpt(article.excerpt);
  } else if (!isFullContent && content && content.length > 30) {
    excerpt = extractExcerptFromContent(content);
  } else if (!isFullContent && article.excerpt) {
    excerpt = cleanExcerpt(article.excerpt);
  }

  const pubDate = new Date(article.pub_date);
  const sectionName = SECTION_NAMES[article.category] || '监管新闻';

  // 北京时间展示（固定 Asia/Shanghai，避免 Vercel UTC 服务器导致慢 8 小时）
  const formatDate = (d: Date) => formatDateSafe(d);

  // 相关阅读：正文已就绪后再取，取不到就不显示这一栏，不影响正文
  const related = await fetchRelatedArticles(supabase, {
    id: article.id,
    event_id: (article as any).event_id,
    category: article.category,
  });

  // 「本文有误」把文章标题与地址带给站内反馈表单，用户不必再手抄一遍
  const correctionHref = `/feedback?${new URLSearchParams({
    reason: '站内正文不完整、标题与正文不符或正文混入导航广告',
    title: cleanDisplayTitle(article.title),
    url: `${DEFAULT_ORIGIN}/article/${article.id}`,
  }).toString()}`;

  return (
    <AppShell wide>
      <ViewTracker
        articleId={article.id}
        articleTitle={cleanDisplayTitle(article.title)}
        sourceName={article.source_name}
      />
      <article>
        <header className="article-head">
        <div className="article-source">
          <Link href="/" className="soft-button">返回精选</Link>
          <span className="feed-tag">{sectionName}</span>
          <span>{article.source_name}</span>
          {toTierScore(article.score) !== null && (
            <span className="feed-item-score" title={TIER_LABELS[toTierScore(article.score)!].desc}>
              {toTierScore(article.score)} 分 · {tierName(toTierScore(article.score))}
            </span>
          )}
          <time className="text-xs text-[var(--muted)]" dateTime={article.pub_date}>
            {formatDate(pubDate)}
          </time>
          {formatRelativeTime(article.pub_date) && (
            <span className="text-xs text-[var(--muted)]">· {formatRelativeTime(article.pub_date)}</span>
          )}
          {article.scoring_method && (
            <>
              <span className="text-xs text-[var(--line)]">|</span>
              <span className="text-xs text-[var(--muted)]">
                {article.scoring_method === 'llm' ? 'AI 评分' : '规则评分'}
              </span>
            </>
          )}
        </div>
        <h1 className="article-title">{cleanDisplayTitle(article.title)}</h1>
        {EnglishTitle && (
          <p className="article-original-title" lang="en">{EnglishTitle}</p>
        )}

        {/* AI Selection Reason */}
        {article.ai_reason && article.scoring_method !== 'rule' && (
          <div className="article-reason">
            <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
            </svg>
            <span>AI: {article.ai_reason}</span>
          </div>
        )}

        {/* Excerpt */}
        {excerpt && <p className="article-lead">{excerpt}</p>}
        <AiBrief title={cleanDisplayTitle(article.title)} content={content || ''} />
        </header>

        {/* Content — 优先渲染HTML，降级为纯文本 */}
        {isFullContent && <div className="mt-9 mb-5 pb-2 border-b border-[var(--line)] text-xs text-[var(--muted)] tracking-widest">内容原文 · 已收录全文</div>}
        {isFullContent && contentHtml ? (
          <div className="article-content">
            <article
              className="article-body"
              dangerouslySetInnerHTML={{ __html: contentBody }}
            />
          </div>
        ) : isFullContent && content && content.length > 20 ? (
          <div className="article-content">
            <div className="text-[var(--ink)] leading-7 text-[15px] space-y-4">
              {content.split(/(?<=[。！？\n])\s*/).filter((p: string) => p.trim().length > 5).map((para: string, i: number) => (
                <p key={i} className="indent-8">{para.trim()}</p>
              ))}
            </div>
          </div>
        ) : (
          <div className="article-content text-center text-[var(--muted)] text-sm">
            <p>此条内容未达到站内全文标准，因此不展示为文章正文。</p>
            <p className="mt-2">{contentQuality.reason}；请查看原始链接获取完整内容。</p>
          </div>
        )}

        {/* 相关阅读：同一事件的其他报道优先，不足退化为同栏目 */}
        {related.length > 0 && (
          <section className="related">
            <div className="rpt-h">
              <span className="rpt-h-bar" />
              <div>
                <p className="rpt-h-eyebrow">RELATED READING</p>
                <h2 className="section-title mt-1">相关阅读</h2>
              </div>
            </div>
            <ul className="related-list">
              {related.map((item) => (
                <li key={item.id}>
                  <Link href={`/article/${item.id}`} className="related-item">
                    <span className="related-tag">{SECTION_NAMES[item.category] || '监管新闻'}</span>
                    <span className="related-title">{cleanDisplayTitle(item.title)}</span>
                    <span className="related-meta">
                      {item.source_name} · {formatDate(new Date(item.pub_date))}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Actions */}
        <div className="mt-8 border-t border-[var(--line)] pt-6">
          <div className="article-foot-bar">
            <div className="text-xs text-[var(--muted)] article-foot-meta">
              <div>来源：{article.source_name}</div>
              {article.created_at && (
                <div>入库：{formatDate(new Date(article.created_at))}</div>
              )}
            </div>
            <div className="article-foot-actions">
              <ArticleActions
                articleId={article.id}
                articleTitle={cleanDisplayTitle(article.title)}
              />
              {/* 三个链接按钮成组：空间不够时整组换行，不会把「查看原文」单独留在下一行 */}
              <div className="article-foot-links">
                <Link href="/" className="soft-button">返回精选</Link>
                <Link href={correctionHref} className="soft-button">本文有误</Link>
                <a href={article.link} target="_blank" rel="noopener noreferrer"
                  className="primary-button">
                  查看原文
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                  </svg>
                </a>
              </div>
            </div>
          </div>
        </div>
      </article>
    </AppShell>
  );
}
