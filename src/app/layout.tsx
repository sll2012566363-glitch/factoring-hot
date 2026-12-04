import type { Metadata, Viewport } from 'next';
import './globals.css';
import { AuthProvider } from '@/components/auth/AuthProvider';
import { DEFAULT_ORIGIN, SITE_NAME } from '@/lib/agent-config';

/**
 * 站点级元信息。
 *
 * metadataBase 必须在，否则 og:image 用相对路径时，抓取方（微信、微博、
 * 各种 unfurl 服务）拿不到绝对地址，分享卡就是一行光秃秃的文字。
 */
export const metadata: Metadata = {
  metadataBase: new URL(DEFAULT_ORIGIN),
  title: {
    default: `${SITE_NAME} - 供应链金融资讯聚合`,
    template: `%s · ${SITE_NAME}`,
  },
  description:
    '基于 110+ 权威信源（监管、协会、交易所、媒体，含产业链上下游），AI 五维评分，聚焦深度解读、行业前沿模式、监管新闻、争议解决、规范文件五大维度的供应链金融资讯平台',
  keywords: ['保理', '供应链金融', 'ABS', '应收账款', '金融资讯', '供应链金融热榜'],
  authors: [{ name: 'Supply Chain Finance HOT' }],
  alternates: { canonical: '/' },
  openGraph: {
    title: SITE_NAME,
    description: '供应链金融资讯聚合：110+ 权威信源，AI 五维评分，实时追踪监管与争议动态。',
    type: 'website',
    locale: 'zh_CN',
    url: '/',
    siteName: SITE_NAME,
    images: [{ url: '/og.png', width: 1200, height: 630, alt: `${SITE_NAME} · 供应链金融资讯平台` }],
  },
  twitter: {
    card: 'summary_large_image',
    title: SITE_NAME,
    description: '供应链金融资讯聚合 · 110+ 权威信源 · AI 五维评分',
    images: ['/og.png'],
  },
  robots: { index: true, follow: true },
};

export const viewport: Viewport = {
  themeColor: '#1c3f81',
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
