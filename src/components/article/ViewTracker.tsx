'use client';

import { useEffect } from 'react';
import { recordArticleView } from '@/lib/analytics';

export default function ViewTracker({
  articleId,
  articleTitle,
  sourceName,
}: {
  articleId: string;
  articleTitle: string;
  sourceName?: string;
}) {
  useEffect(() => {
    void recordArticleView({ articleId, articleTitle, sourceName });
  }, [articleId, articleTitle, sourceName]);

  return null;
}
