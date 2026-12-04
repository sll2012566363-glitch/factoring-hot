'use client';

import { Search, SlidersHorizontal } from 'lucide-react';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { InlineSkeleton, ListSkeleton } from '@/components/PageSkeleton';
import ArticleCard from '@/components/ArticleCard';
import Pagination from '@/components/Pagination';
import { applyLibraryParams, readPage, readQuery, readSection } from '@/lib/library-params';
import type { Article, Category } from '@/types';

const PAGE_SIZE = 30;

const sections: Category[] = [
  { id: 'frontier', name: '前沿解读', icon: '01', description: '评分最高的深度分析文章' },
  { id: 'industry_model', name: '业务与市场', icon: '02', description: '市场趋势与创新实践' },
  { id: 'regulatory', name: '监管政策', icon: '03', description: '政策、监管与合规动态' },
  { id: 'dispute', name: '风险与争议', icon: '04', description: '风险预警与争议解决案例' },
  { id: 'normative', name: '规范文件', icon: '05', description: '规范性文件与制度材料' },
];

function toArticle(item: any): Article {
  return {
    id: item.id,
    title: item.title,
    link: item.url || item.link,
    content: item.content || '',
    excerpt: item.summary || item.excerpt || '',
    pub_date: item.publishedAt || item.pub_date,
    created_at: item.createdAt || item.created_at,
    source_id: item.sourceId || item.source_id || '',
    source_name: item.source || item.source_name || '未知来源',
    category: item.category,
    priority: item.priority || 'normal',
    weight: 0,
    score: item.score,
    score_dimensions: item.scoreDimensions || item.score_dimensions,
    ai_reason: item.ai_reason,
    scoring_method: item.scoringMethod || item.scoring_method,
    content_quality: item.contentTier || 'full',
    review_tier: item.reviewTier || (item.selected === false ? 'signal' : 'selected'),
    is_selected: item.selected,
  };
}

function AllArticlesInner() {
  const searchParams = useSearchParams();
  const urlQuery = searchParams.toString();

  // 首屏直接用 URL 初始化：/all?q=xxx&category=frontier 打开、刷新都能还原
  const [selectedSection, setSelectedSection] = useState<string | null>(() => readSection(searchParams.get('category')));
  const [articles, setArticles] = useState<Article[]>([]);
  const [searchQuery, setSearchQuery] = useState(() => readQuery(searchParams.get('q')));
  const [page, setPage] = useState(() => readPage(searchParams.get('page')));
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const listTopRef = useRef<HTMLDivElement>(null);

  // 顶部搜索框在 /all 页内提交时不会重新挂载本组件，只能靠参数变化把状态同步过来。
  // 依赖用序列化后的字符串而不是 searchParams 对象：对象引用可能每次渲染都变，
  // 那样正在输入的关键词会被 URL 里的旧值一次次覆盖掉。
  useEffect(() => {
    const params = new URLSearchParams(urlQuery);
    setSearchQuery(readQuery(params.get('q')));
    setSelectedSection(readSection(params.get('category')));
    setPage(readPage(params.get('page')));
  }, [urlQuery]);

  // 反过来把当前筛选写回地址栏：刷新和复制链接都能还原。
  // 用 replaceState 而不是路由跳转——每敲一个字都发一次 RSC 请求太重，
  // 而且不该给「后退」塞满中间状态。
  useEffect(() => {
    const params = applyLibraryParams(new URLSearchParams(window.location.search), {
      query: searchQuery,
      section: selectedSection,
      page,
    });
    const query = params.toString();
    const target = query ? `${window.location.pathname}?${query}` : window.location.pathname;
    if (`${window.location.pathname}${window.location.search}` !== target) {
      window.history.replaceState(null, '', target);
    }
  }, [searchQuery, selectedSection, page]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const params = new URLSearchParams({ mode: 'all', take: String(PAGE_SIZE), page: String(page) });
        if (selectedSection) params.set('category', selectedSection);
        if (searchQuery.trim()) params.set('q', searchQuery.trim());
        const response = await fetch(`/api/public/items?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error('资料库暂时无法访问');
        const data = await response.json();
        setArticles((data.items || []).map(toArticle));
        setTotal(data.total || 0);
        setTotalPages(data.totalPages || 1);
      } catch (err: any) {
        if (err?.name !== 'AbortError') setError(err?.message || '加载失败');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [selectedSection, searchQuery, page]);

  const changeSection = (section: string | null) => {
    setSelectedSection(section);
    setPage(1);
  };

  const changePage = (next: number) => {
    setPage(next);
    listTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const selectedLabel = useMemo(() => sections.find(item => item.id === selectedSection)?.name || '全部资料', [selectedSection]);

  return (
    <AppShell>
      <header className="page-intro">
        <p className="page-eyebrow">Research library · Live index</p>
        <h1 className="page-title">实时动态</h1>
        <p className="page-description">这是完整的行业资料库。支持标题、摘要和正文关键词检索；只展示已完成正文核验的相关资讯。</p>
      </header>

      <section className="library-status">
        <div><span className="realtime-dot" /><strong>资料库持续更新</strong><span>{total ? `当前可检索 ${total} 篇` : '正在同步最新资料'}</span></div>
        <span className="library-status-label">{selectedLabel}</span>
      </section>

      <section className="library-controls" aria-label="资料库筛选">
        <label className="feed-search library-search"><Search size={15} /><input value={searchQuery} onChange={event => { setSearchQuery(event.target.value); setPage(1); }} placeholder="搜索标题、摘要、正文或来源…" /></label>
        <div className="library-filter-label"><SlidersHorizontal size={14} /> 分类</div>
        <div className="feed-tabs" role="tablist" aria-label="文章分类">
          <button onClick={() => changeSection(null)} className={`feed-tab ${selectedSection === null ? 'active' : ''}`}>全部</button>
          {sections.map(section => <button key={section.id} onClick={() => changeSection(section.id)} className={`feed-tab ${selectedSection === section.id ? 'active' : ''}`}>{section.name}</button>)}
        </div>
      </section>

      {error && <div className="library-error">{error}</div>}
      <div ref={listTopRef} />
      <div className="library-results-meta">{searchQuery ? `“${searchQuery}”的检索结果` : '最新收录'} <span>共 {total} 篇 · 第 {page}/{totalPages} 页</span></div>
      <div className="mt-1">
        {articles.map(article => <ArticleCard key={article.id} article={article} categoryName={sections.find(section => section.id === article.category)?.name} />)}
      </div>
      {loading && <InlineSkeleton blocks={0} rows={6} label="正在载入资料…" />}
      <Pagination page={page} totalPages={totalPages} onChange={changePage} />
      {!loading && !articles.length && <div className="library-empty"><strong>暂无匹配资料</strong><span>可以换一个关键词，或清除分类筛选。</span></div>}
    </AppShell>
  );
}

/**
 * useSearchParams 在静态预渲染阶段会挂起，必须用 Suspense 包一层；
 * 这样页面仍然静态生成，参数在浏览器里读取，不必为读一个 ?q= 改成动态渲染。
 */
export default function AllArticles() {
  return (
    <Suspense fallback={<AppShell><ListSkeleton rows={6} /></AppShell>}>
      <AllArticlesInner />
    </Suspense>
  );
}
