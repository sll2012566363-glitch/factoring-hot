import { createClient } from '@supabase/supabase-js';
import { fetchArticleContent } from '../lib/article-content';
import { assessContentQuality, contentQualityFields } from '../lib/content-quality';
import { keepProcessAlive } from '../lib/keep-process-alive';
import { isScriptInvoked } from '../lib/script-entry';
import {
  buildBilingualHtml,
  buildBilingualText,
  isForeignSource,
  needsTranslation,
  splitParagraphs,
  wrapOriginalTitle,
} from '../lib/i18n';
import { translateArticle } from '../lib/translate';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

/** content 字段存纯文本的上限。检索与评分够用，再长只是白占空间。 */
const CONTENT_MAX_LENGTH = 5000;

interface Article {
  id: string;
  title: string;
  link: string;
  content: string | null;
  content_html?: string | null;
  pub_date: string;
  status?: string | null;
  content_checked_at?: string | null;
  source_id?: string | null;
}

interface EnrichResult {
  title: string | null;
  content: string;
  content_html: string;
  excerpt: string;
  pub_date: string | null;
  cover_image: string | null;
  /** title 是否为中文译文（译文要无条件覆盖原标题，不受「原标题被截断」规则约束）。 */
  titleIsTranslation: boolean;
  /** 是否做了双语处理（用于日志与后续排查）。 */
  bilingual: boolean;
}

/**
 * 按句末截断。
 *
 * 原来只找「。」——英文正文里一个「。」都没有，`lastIndexOf` 返回 -1，
 * `+1 || 5000` 兜到 5000，等于硬切在半个单词上。英文补上 . ! ? 三种句末。
 */
function truncateText(text: string, limit = CONTENT_MAX_LENGTH): string {
  if (text.length <= limit) return text;
  const head = text.slice(0, limit);
  const end = Math.max(
    head.lastIndexOf('。'), head.lastIndexOf('！'), head.lastIndexOf('？'),
    head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '),
  );
  // 句末砍掉半篇就不要砍了，宁可硬截
  return end > limit * 0.5 ? head.slice(0, end + 1) : head;
}

/** 摘要取头两段译文；一段译文都没有时退回原文摘要，不编。 */
function buildBilingualExcerpt(translated: string[], fallback: string): string {
  const usable = translated
    .map((p) => (p || '').trim())
    .filter((p) => p.length >= 12);
  if (usable.length === 0) return fallback;
  const joined = usable.slice(0, 2).join('');
  return joined.length > 200 ? `${joined.slice(0, 200)}…` : joined;
}

async function enrichArticle(article: Article): Promise<EnrichResult | null> {
  const fetched = await fetchArticleContent(article.link);
  if (!fetched) return null;

  // 外文源一律走双语；非外文源但标题一看就不是中文（如转载的英文稿）也走。
  const bilingual = isForeignSource(article.source_id) || needsTranslation(fetched.title);

  if (bilingual) {
    const originalTitle = (fetched.title || article.title || '').trim();
    const paragraphs = splitParagraphs(fetched.html);
    const translated = await translateArticle(originalTitle, paragraphs);
    const body = buildBilingualHtml(fetched.html, translated.paragraphs).trim() || fetched.html;
    // 原文标题只在「确实不是中文」时才做副行，否则中文标题会在 h1 下面重复一遍
    const withSubtitle = needsTranslation(originalTitle)
      ? `${wrapOriginalTitle(originalTitle)}\n${body}`
      : body;

    return {
      // 译文缺位就保留英文标题：英文标题也好过空标题
      title: translated.title || originalTitle || null,
      content: truncateText(buildBilingualText(paragraphs, translated.paragraphs)),
      content_html: withSubtitle,
      excerpt: buildBilingualExcerpt(translated.paragraphs, fetched.excerpt),
      pub_date: fetched.pubDate,
      cover_image: fetched.coverImage,
      titleIsTranslation: !!translated.title,
      bilingual: true,
    };
  }

  const content = truncateText(fetched.text);
  return {
    title: fetched.title,
    content,
    content_html: fetched.html,
    excerpt: fetched.excerpt,
    pub_date: fetched.pubDate,
    cover_image: fetched.coverImage,
    titleIsTranslation: false,
    bilingual: false,
  };
}

export async function runEnrich() {
  console.log('📰 Starting article enrichment (with HTML preservation)...\n');
  const retryBefore = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Fetch articles with empty or null content, skipping pre-filtered-out articles
  const { data: nullArticles, error } = await supabase
    .from('articles')
    .select('id, title, link, content, content_html, content_checked_at, pub_date, status, source_id')
    .is('content', null)
    .eq('pre_filtered', true)
    .or(`content_checked_at.is.null,content_checked_at.lt.${retryBefore}`)
    .order('created_at', { ascending: false })
    .limit(500);

  if (error) {
    console.error('Failed to fetch articles:', error);
    throw error;
  }

  // Also fetch articles with empty string content
  const { data: emptyArticles, error: emptyError } = await supabase
    .from('articles')
    .select('id, title, link, content, content_html, content_checked_at, pub_date, status, source_id')
    .eq('content', '')
    .eq('pre_filtered', true)
    .or(`content_checked_at.is.null,content_checked_at.lt.${retryBefore}`)
    .order('created_at', { ascending: false })
    .limit(500);

  // Also fetch articles that have plain text content but no content_html yet
  const { data: noHtmlArticles, error: noHtmlError } = await supabase
    .from('articles')
    .select('id, title, link, content, content_html, content_checked_at, pub_date, status, source_id')
    .is('content_html', null)
    .not('content', 'is', null)
    .neq('content', '')
    .eq('pre_filtered', true)
    .or(`content_checked_at.is.null,content_checked_at.lt.${retryBefore}`)
    .order('created_at', { ascending: false })
    .limit(200);

  if (emptyError) throw emptyError;
  if (noHtmlError) throw noHtmlError;

  // Combine and deduplicate
  const allArticles: Article[] = [];
  const seenIds = new Set<string>();

  for (const a of [...(nullArticles || []), ...(emptyArticles || []), ...(noHtmlArticles || [])]) {
    if (!seenIds.has(a.id) && a.link) {
      seenIds.add(a.id);
      allArticles.push(a);
    }
  }

  // Cap at 500
  const toProcess = allArticles.slice(0, 500);

  console.log(`Found ${toProcess.length} articles to enrich\n`);

  let enriched = 0;
  let failed = 0;

  for (let i = 0; i < toProcess.length; i++) {
    const article = toProcess[i];
    const progress = `[${i + 1}/${toProcess.length}]`;
    console.log(`${progress} ${article.title.substring(0, 50)}...`);

    const result = await enrichArticle(article);

    if (!result) {
      failed++;
      const { error: updateError } = await supabase.from('articles').update(
        contentQualityFields({ content: article.content, content_html: article.content_html }),
      ).eq('id', article.id);
      if (updateError) throw updateError;
      console.log(`  ✗ Could not enrich\n`);
    } else {
      const updatePayload: Record<string, any> = {
        content: result.content,
        content_html: result.content_html,
        excerpt: result.excerpt,
        ...contentQualityFields({ content: result.content, content_html: result.content_html }),
      };

      // 译文标题无条件覆盖原标题；只有非双语路径才走「原标题被站点截断」的修补规则。
      if (result.titleIsTranslation && result.title) {
        updatePayload.title = result.title;
      } else if (
        result.title
        && /(?:\.{3}|…)$/.test(article.title)
        && result.title.length > article.title.replace(/(?:\.{3}|…)$/, '').length
      ) {
        updatePayload.title = result.title;
      }

      // A source adapter can recover a body after a prior contentless pass.
      // Reopen any terminal no-content record that now carries usable content
      // (full body OR summary-tier excerpt from e.g. JS-rendered quick-news
      // pages) for LLM scoring — the score layer gates on quality itself.
      if (article.status === 'rejected' && assessContentQuality({
        content: result.content,
        content_html: result.content_html,
      }).tier !== 'external') {
        updatePayload.status = 'pending';
        updatePayload.scoring_method = null;
        updatePayload.scored_at = null;
        updatePayload.ai_reason = null;
      }

      if (result.cover_image) {
        updatePayload.cover_image = result.cover_image;
      }

      if (result.pub_date) {
        updatePayload.pub_date = result.pub_date;
      }

      const { error: updateError } = await supabase
        .from('articles')
        .update(updatePayload)
        .eq('id', article.id);

      if (updateError) {
        console.log(`  ✗ Update failed: ${updateError.message}`);
        failed++;
      } else {
        enriched++;
        const dateNote = result.pub_date ? ` +date` : '';
        const coverNote = result.cover_image ? ` +cover` : '';
        const langNote = result.bilingual ? ' +双语' : '';
        const imgCount = (result.content_html.match(/<img/g) || []).length;
        console.log(`  ✓ ${result.content.length} chars, ${imgCount} imgs${dateNote}${coverNote}${langNote}\n`);
      }
    }

    // 0.8s delay between requests to be polite
    if (i < toProcess.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 800));
    }
  }

  console.log(`\n✅ Enrichment complete!`);
  console.log(`   Enriched: ${enriched}`);
  console.log(`   Failed:   ${failed}`);
  console.log(`   Total:    ${toProcess.length}`);
  return { enriched, failed, total: toProcess.length };
}

const isMain = isScriptInvoked(/enrich-articles/);
if (isMain) {
  keepProcessAlive(runEnrich()).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
