'use client';

import { useEffect, useState } from 'react';
import { Bookmark, Heart } from 'lucide-react';
import { useAuth } from '@/components/auth/AuthProvider';
import {
  addFavorite,
  addLike,
  isFavorited,
  isLiked,
  removeFavorite,
  removeLike,
} from '@/lib/account';

/**
 * 文章的两个个人动作。
 *
 * 点赞与收藏刻意分开：点赞是「我认同这篇」，收藏是「我待会儿要再看」。
 * 合成一个按钮看着简洁，但用户的心智里这是两件事，混在一起账号页就没法分栏。
 */
export default function ArticleActions({
  articleId,
  articleTitle,
}: {
  articleId: string;
  articleTitle: string;
}) {
  const { session, isPending, openLogin } = useAuth();
  const [liked, setLiked] = useState(false);
  const [favorited, setFavorited] = useState(false);
  const [busy, setBusy] = useState<'like' | 'favorite' | null>(null);
  const [hint, setHint] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (!session) {
      setLiked(false);
      setFavorited(false);
      return;
    }
    void isLiked(articleId, session.user.id).then((value) => {
      if (!cancelled) setLiked(value);
    });
    void isFavorited(articleId, session.user.id).then((value) => {
      if (!cancelled) setFavorited(value);
    });
    return () => {
      cancelled = true;
    };
  }, [articleId, session]);

  async function toggleLike() {
    if (!session) {
      openLogin();
      return;
    }
    // 待激活账号连写入都会被 RLS 拦掉，与其让人点了看到「操作失败」，不如直接说清原因
    if (isPending) {
      setHint('账号待激活：到「我的主页」填邀请码后即可点赞');
      return;
    }
    setBusy('like');
    setHint('');
    const next = !liked;
    const ok = next
      ? await addLike(articleId, articleTitle)
      : await removeLike(articleId, session.user.id);
    if (ok) {
      setLiked(next);
      setHint(next ? '已点赞' : '已取消点赞');
    } else {
      setHint('操作失败，请稍后再试');
    }
    setBusy(null);
  }

  async function toggleFavorite() {
    if (!session) {
      openLogin();
      return;
    }
    if (isPending) {
      setHint('账号待激活：到「我的主页」填邀请码后即可收藏');
      return;
    }
    setBusy('favorite');
    setHint('');
    const next = !favorited;
    const ok = next
      ? await addFavorite(articleId, articleTitle)
      : await removeFavorite(articleId, session.user.id);
    if (ok) {
      setFavorited(next);
      // 提示只报状态，不写路径：这句话太长，会把整行按钮挤成竖排
      setHint(next ? '已收藏' : '已取消收藏');
    } else {
      setHint('操作失败，请稍后再试');
    }
    setBusy(null);
  }

  return (
    <div className="article-like-wrap">
      <button
        type="button"
        className={`article-like ${liked ? 'is-liked' : ''}`}
        onClick={toggleLike}
        disabled={busy === 'like'}
        aria-pressed={liked}
      >
        <Heart size={15} fill={liked ? 'currentColor' : 'none'} />
        {liked ? '已点赞' : '点赞'}
      </button>
      <button
        type="button"
        className={`article-like ${favorited ? 'is-favorited' : ''}`}
        onClick={toggleFavorite}
        disabled={busy === 'favorite'}
        aria-pressed={favorited}
      >
        <Bookmark size={15} fill={favorited ? 'currentColor' : 'none'} />
        {favorited ? '已收藏' : '收藏'}
      </button>
      {!session && <span className="article-like-hint">登录后可点赞、收藏并保留记录</span>}
      {hint && <span className="article-like-hint">{hint}</span>}
    </div>
  );
}
