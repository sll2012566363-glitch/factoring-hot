/**
 * 页面骨架。
 *
 * 存在的理由只有一个：点导航时不要白屏。
 *
 * Next 的 App Router 在目标路由没有 loading 边界时，会一直停在旧页面上等
 * 服务端渲染完成；而板块页要查库，慢的时候浏览器先给出的是托管网关那张
 * 空白过场页——「正在加载行业资讯…」。有了 loading 边界，跳转立刻有反馈，
 * 而且保留站点的报头与导航，观感上是「内容在长出来」而不是「网站没了」。
 *
 * 骨架刻意做成报纸的样子：藏青实线、灰块、直角，不用圆角卡片和旋转圈。
 *
 * ⚠️ 不要把 loading.tsx 加回 `src/app/`（根级）或 `src/app/article/[id]/`。
 *
 * 原因（2026-12-10 实测确认）：loading.tsx 会在该 segment 上开一个 Suspense 边界，
 * Next 会**先把响应头和外壳刷出去**，然后才渲染页面主体。于是页面里的 `notFound()`
 * 执行时状态行已经发出去了，改不回来——全站就变成「HTTP 200 + 页面不存在」的软 404。
 * 一定要复现的话，删掉这两个文件前后各测一次：
 *   curl -s -o /dev/null -w "%{http_code}" /article/00000000-0000-0000-0000-000000000000
 * 有边界 → 200（错）；没边界 → 404（对）。
 *
 * 现在只在不会调用 `notFound()` 的列表页保留骨架：/all、/topics、/regions、/report*。
 * 文章详情页宁可没有骨架（查询约 1 秒），也不能让全站 404 都变成软 404——
 * 那意味着爬虫和 Agent 会把「页面不存在」当成正常内容收录。
 */

export function ListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="skel" aria-busy="true" aria-live="polite">
      <span className="skel-sr">正在载入内容…</span>

      <div className="skel-intro">
        <span className="skel-line skel-eyebrow" />
        <span className="skel-line skel-title" />
        <span className="skel-line skel-desc" />
        <span className="skel-line skel-desc is-short" />
      </div>

      <div className="skel-masthead" />

      <div className="skel-rows">
        {Array.from({ length: rows }).map((_, index) => (
          <div className="skel-row" key={index}>
            <span className="skel-thumb" />
            <div className="skel-row-main">
              <span className="skel-line skel-h" style={{ width: `${88 - index * 6}%` }} />
              <span className="skel-line skel-p" />
              <span className="skel-line skel-p is-short" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ArticleSkeleton() {
  return (
    <div className="skel" aria-busy="true" aria-live="polite">
      <span className="skel-sr">正在载入文章…</span>

      <div className="skel-intro">
        <span className="skel-line skel-eyebrow" />
        <span className="skel-line skel-title is-tall" />
        <span className="skel-line skel-desc" />
      </div>

      <div className="skel-masthead" />

      <div className="skel-body">
        {[96, 100, 94, 98, 72].map((width, index) => (
          <span className="skel-line skel-p is-body" key={index} style={{ width: `${width}%` }} />
        ))}
      </div>
    </div>
  );
}

/**
 * 页面框架已经渲染出来、只有正文数据还没到时用这个。
 * 这些板块是客户端取数（日报要按日期切换），所以不适合整页骨架——
 * 换成正文区的占位块，避免只留一行「加载中...」在空白里发飘。
 */
export function InlineSkeleton({
  blocks = 2,
  rows = 3,
  label = '正在载入内容…',
}: {
  blocks?: number;
  rows?: number;
  label?: string;
}) {
  return (
    <div className="skel skel--inline" aria-busy="true" aria-live="polite">
      <span className="skel-sr">{label}</span>
      {Array.from({ length: blocks }).map((_, index) => (
        <div className="skel-block" key={index}>
          <span className="skel-line skel-h" style={{ width: `${62 - index * 8}%` }} />
          <span className="skel-line skel-p" />
          <span className="skel-line skel-p is-short" />
        </div>
      ))}
      {rows > 0 && (
        <div className="skel-rows">
          {Array.from({ length: rows }).map((_, index) => (
            <div className="skel-row" key={index}>
              <span className="skel-thumb" />
              <div className="skel-row-main">
                <span className="skel-line skel-p" style={{ width: `${80 - index * 7}%`, height: 15 }} />
                <span className="skel-line skel-p is-short" />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
