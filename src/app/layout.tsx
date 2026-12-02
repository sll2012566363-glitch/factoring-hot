import type { Metadata } from 'next';
import './globals.css';
import { AuthProvider } from '@/components/auth/AuthProvider';

export const metadata: Metadata = {
  title: '保理热榜 - 保理与供应链金融资讯聚合',
  description: '基于 50+ 权威信源（监管、协会、交易所、媒体），AI 五维评分，聚焦深度解读、业务与市场、监管政策、风险与争议、规范文件五大维度的保理与供应链金融资讯平台',
  keywords: ['保理', '供应链金融', 'ABS', '应收账款', '金融资讯'],
  authors: [{ name: 'Factoring HOT' }],
  openGraph: {
    title: '保理热榜',
    description: '保理与供应链金融资讯聚合',
    type: 'website',
  }
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
