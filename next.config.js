/** @type {import('next').NextConfig} */
const path = require('path');

// 开发模式下 React 需要 eval() 才能热更新；生产构建不需要，也别放开。
const isDev = process.env.NODE_ENV === 'development';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  // 开发模式 React 热更新要用 eval()，生产构建不需要；只在 dev 放开。
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data:",
  "font-src 'self' data:",
  "frame-src 'self' https://www.workbuddy.cn https://open.weixin.qq.com",
  // dev 还要连本机的 HMR websocket；upgrade-insecure-requests 会把 ws:// 抬成 wss://，dev 下必须关掉。
  `connect-src 'self' https://*.supabase.co https://www.workbuddy.cn https://*.workbuddy.host${isDev ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join('; ');

const nextConfig = {
  reactStrictMode: true,
  turbopack: { root: path.resolve(__dirname) },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '*.supabase.co',
      },
      {
        protocol: 'https',
        hostname: '*.pbc.gov.cn',
      },
      {
        protocol: 'https',
        hostname: '*.nfra.gov.cn',
      },
    ],
    unoptimized: true,
  },
  async rewrites() {
    return [
      // Map .xml URLs to actual route handlers
      { source: '/feed.xml', destination: '/feed' },
      { source: '/feed/all.xml', destination: '/feed/all' },
      { source: '/feed/full.xml', destination: '/feed/full' },
      { source: '/feed/daily.xml', destination: '/feed/daily' },
      { source: '/feed/weekly.xml', destination: '/feed/weekly' },
      { source: '/feed/monthly.xml', destination: '/feed/monthly' },
      { source: '/feed/category/:cat.xml', destination: '/feed/category/:cat' },
      // 全文版分类订阅：/feed/full/category/{id}.xml
      { source: '/feed/full/category/:cat.xml', destination: '/feed/full/category/:cat' },
    ];
  },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        // frame-src：登录面板用 iframe 内嵌微信官方扫码页（授权中转 workbuddy.cn
        // 会 302 到 open.weixin.qq.com）。原策略只有 default-src 'self'，
        // 没写 frame-src 就继承 default-src，第三方 iframe 一律被拦——表现是
        // 二维码区域一片空白。
        //
        // frame-ancestors 从 'none' 放宽到 'self'：扫码确认后，微信会把 iframe
        // 跳到 /login/wechat 换会话，那一跳是「本站的页面被本站的 iframe 加载」，
        // 'none' 会把它拦成 refused to connect。'self' 仍然挡住所有外站嵌套。
        { key: 'Content-Security-Policy', value: CONTENT_SECURITY_POLICY },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
      ],
    }];
  },
}

module.exports = nextConfig
