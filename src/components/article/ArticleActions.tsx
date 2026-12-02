'use client';

import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import { addLike, isLiked, removeLike } from '@/lib/account';

export default function ArticleActions({
  articleId,
  articleTitle,
}: {
  articleId: string;
  articleTitle: string;
}) {
  const { session, openLogin } = useAuth();
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (!session) {
      setLiked(false);
      return;
    }
    isLiked(articleId, session.user.id).then((value) => {
      if (!cancelled) setLiked(value);
    });
    return () => {
      cancelled = true;
    };
  }, [articleId, session]);

  async function toggle() {
    if (!session) {
      openLogin();
      return;
    }
    setBusy(true);
    setHint('');
    const next = !liked;
    const ok = next
      ? await addLike(articleId, articleTitle)
      : await removeLike(articleId, session.user.id);
    if (ok) {
      setLiked(next);
      setHint(next ? '已点赞' : '已取消');
    } else {
      setHint('操作失败，请稍后再试');
    }
    setBusy(false);
  }

  return (
    <div className="article-like-wrap">
      <button
        type="button"
        className={`article-like ${liked ? 'is-liked' : ''}`}
        onClick={toggle}
        disabled={busy}
        aria-pressed={liked}
      >
        <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        {liked ? '已点赞' : '点赞'}
      </button>
      {!session && <span className="article-like-hint">登录后可点赞并保留记录</span>}
      {hint && <span className="article-like-hint">{hint}</span>}
    </div>
  );
}
