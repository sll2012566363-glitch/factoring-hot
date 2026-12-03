/**
 * 云服务配置（纯常量，不引 SDK）。
 *
 * 单独成文件的原因：脚本（GitHub Actions 里的 Node）也要读云库的 AI 开关，
 * 而 `@tencent-ai/workbuddy-cloud-sdk` 是浏览器/小程序向的入口，脚本里引它多一层风险。
 * 这几个值本身是**可公开**的客户端配置（publishableKey 只标识应用、不含权限），
 * 所以放在能同时被两侧引用的模块里是安全的。
 */

export const cloudConfig = {
  endpoint: 'https://factoring-hot-news.app.workbuddy.host',
  oauthRelayBaseUrl: 'https://www.workbuddy.cn/v2/as/genie-baas/oauth',
  publishableKey: 'wbpk_hZW7EJzEdVDNghJsga67y2_nyOm66hV66RSuZp8FTTCvuFEeU7rBEL9',
} as const;
