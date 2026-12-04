import { ListSkeleton } from '@/components/PageSkeleton';

/** 根级兜底：任何未单独定义骨架的板块都走这里，不会再白屏 */
export default function Loading() {
  return <ListSkeleton />;
}
