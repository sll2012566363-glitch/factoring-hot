'use client';

import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { Article } from '@/types';
import { formatDateSafe, formatRelativeTime } from '@/lib/date-utils';
import { cleanDisplayTitle, cleanExcerpt } from '@/lib/display-title';
import { toTierScore } from '@/lib/score-tier';

export default function ArticleCard({ article, categoryName }: { article: Article; categoryName?: string }) {
  // 展示用五档分（100/90/80/70/60）；原始分仍留在 article.score 里做排序。
  const score = toTierScore(article.score);
  // 时间展示：优先显示本站真实收录时间（created_at），避免来源只提供日期、
  // 被存成 UTC 00:00、转北京时间后变成"08:00"的假象。当天收录的显示相对
  // 时间（"x分钟前/x小时前"）强化实时感；更早的显示绝对收录时刻（含时分）。
  // 仅当收录时间缺失时才回退到原文发布时间。
  const displayTs = article.created_at || article.pub_date;
  const now = new Date();
  const displayDate = new Date(displayTs);
  const sameDay = displayDate.toDateString() === now.toDateString();
  const relative = formatRelativeTime(displayTs);
  const time = sameDay && relative
    ? relative
    : (formatDateSafe(displayTs).match(/(\d{2}:\d{2})/)?.[1] || formatDateSafe(displayTs));
  const precise = `${formatDateSafe(displayTs)}${article.created_at && article.pub_date ? ` · 原文 ${formatDateSafe(article.pub_date)}` : ''}`;
  // 站点只发布终审内容，卡片上不再出现"待复核/待 AI 评估"这类内部流程状态。
  const hasBody = Boolean(article.content);
  // 摘要里常混着来源站点的"发表时间/文章来源/浏览次数"表头，展示前切掉。
  const summary = cleanExcerpt(article.excerpt || article.content);
  return (
    <article className="feed-item">
      <time className="feed-item-time" dateTime={displayTs} title={precise}>{time}</time>
      <div className="feed-item-main">
        <div className="feed-item-meta">
          <span>{article.source_name}</span>
          {hasBody && <span className="content-proof">全文已收录</span>}
          {score !== null && <><span>·</span><span className="feed-item-score">{score}</span></>}
        </div>
        <h3><Link href={`/article/${article.id}`}>{cleanDisplayTitle(article.title)}</Link></h3>
        {summary && <p className="feed-item-summary">{summary}</p>}
        <div className="feed-item-bottom">
          {categoryName && <span className="feed-tag">{categoryName}</span>}
          {article.ai_reason && article.scoring_method !== 'rule' && <span className="feed-reason">推荐理由：{article.ai_reason}</span>}
          <a href={article.link} target="_blank" rel="noopener noreferrer" className="feed-external" title="查看原文"><ArrowUpRight size={15} /></a>
        </div>
      </div>
    </article>
  );
}
