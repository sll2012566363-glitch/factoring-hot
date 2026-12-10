import type { MetadataRoute } from 'next';
import { DEFAULT_ORIGIN, link } from '@/lib/agent-config';

/**
 * 爬虫策略。
 *
 * 为什么单独有这个文件：内容站不给 robots.txt，等于把「哪些路径可以抓、
 * sitemap 在哪」两件事都交给爬虫自己猜——猜的结果通常是把后台和登录页也爬一遍。
 *
 * 公开 API（/api/v1/*）与 RSS 是**希望**被抓的，所以只挡后台与个人页。
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/api/v1/', '/feed/', '/llms.txt', '/openapi-v1.json'],
        disallow: ['/admin', '/api/admin/', '/api/cron/', '/account', '/login', '/feedback'],
      },
    ],
    // sitemap 的地址必须带分享码：爬虫第一次来没有 cookie，
    // 不带码的 /sitemap.xml 在云托管域名上是 403，等于整份站点地图抓不到。
    sitemap: link(DEFAULT_ORIGIN, '/sitemap.xml'),
    host: DEFAULT_ORIGIN,
  };
}
