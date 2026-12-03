import { redirect } from 'next/navigation';

/**
 * 报告归档已并入日报/周刊/月刊各页面（往期期次在各页侧栏切换）。
 * 保留本路由，把旧的 /archive 链接重定向到日报页，避免收藏了旧链接的人撞 404。
 */
export default function ArchivePage() {
  redirect('/report');
}
