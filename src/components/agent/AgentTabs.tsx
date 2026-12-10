'use client';

import { useState } from 'react';

import {
  API_VERSION,
  CATEGORIES,
  CADENCE_TIPS,
  ERROR_CODES,
  MCP_TOOLS,
  RSS_FEEDS,
  V1_ENDPOINTS,
  link,
} from '@/lib/agent-config';

type TabKey = 'skill' | 'mcp' | 'rss' | 'api';

const TABS: Array<{ key: TabKey; name: string; tagline: string; who: string }> = [
  { key: 'skill', name: 'Agent Skill', tagline: '装一次，以后不用再更新', who: 'Claude Code、Codex、Gemini CLI、OpenCode' },
  { key: 'mcp', name: 'MCP', tagline: `填一个地址，多出 ${MCP_TOOLS.length} 个工具`, who: 'Claude 桌面版、Cursor、Cherry Studio' },
  { key: 'rss', name: 'RSS', tagline: '复制地址，用阅读器订阅', who: 'Reeder、Folo、Inoreader、n8n' },
  { key: 'api', name: 'REST API', tagline: '匿名 GET，自己写程序取数', who: '脚本、机器人、小程序、看板' },
];

function CopyButton({ value, label = '复制' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      // 剪贴板 API 在非安全上下文或旧浏览器里不可用，退回 old-school 方案。
      const el = document.createElement('textarea');
      el.value = value;
      el.style.position = 'fixed';
      el.style.opacity = '0';
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <button type="button" className="agent-copy" onClick={copy} aria-label={`${label}：${value}`}>
      {copied ? '已复制' : label}
    </button>
  );
}

function UrlRow({ name, url, note }: { name?: string; url: string; note?: string }) {
  return (
    <div className="agent-url">
      <div className="agent-url-main">
        {name && <span className="agent-url-name">{name}</span>}
        <code>{url}</code>
        {note && <span className="agent-url-note">{note}</span>}
      </div>
      <CopyButton value={url} />
    </div>
  );
}

function CodeBlock({ code, caption }: { code: string; caption?: string }) {
  return (
    <div className="agent-code">
      <div className="agent-code-main">
        {caption && <span className="agent-code-caption">{caption}</span>}
        <pre>{code}</pre>
      </div>
      <CopyButton value={code} />
    </div>
  );
}

export default function AgentTabs({ origin }: { origin: string }) {
  const [tab, setTab] = useState<TabKey>('skill');

  const skillPrompt =
    `请安装「供应链金融 HOT」Skill：${link(origin, '/factoring-skill/README.md')}\n`
    + `装完在你平时执行命令的环境里请求一次 ${link(origin, '/api/v1/version')}；连不上的话，告诉我要怎么给你开联网。\n`
    + `装完告诉我是否需要开启新会话。`;

  const claudeMcpCmd = `claude mcp add --transport http factoring-hot '${link(origin, '/api/mcp')}'`;
  const codexMcpCmd = `codex mcp add factoring-hot --url ${link(origin, '/api/mcp')}`;
  const mcpJson = `{
  "mcpServers": {
    "factoring-hot": {
      "type": "http",
      "url": "${link(origin, '/api/mcp')}"
    }
  }
}`;
  const firstRequest = `curl --compressed '${link(origin, '/api/v1/items?mode=selected&window=24h&limit=20')}'`;
  const etagRequest =
    `# 第一次：保存响应头里的 ETag\n`
    + `curl -i '${link(origin, '/api/v1/items?mode=selected&window=24h&limit=20')}'\n`
    + `# 之后带上 If-None-Match；返回 304 就是没变化\n`
    + `curl -i -H 'If-None-Match: <上次的 ETag>' '${link(origin, '/api/v1/items?mode=selected&window=24h&limit=20')}'`;

  return (
    <>
      {/* ── 四选一 ─────────────────────────────────────── */}
      <div className="agent-picker" role="tablist" aria-label="接入方式">
        {TABS.map(item => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            className={`agent-pick${tab === item.key ? ' is-active' : ''}`}
            onClick={() => setTab(item.key)}
          >
            <span className="agent-pick-name">{item.name}</span>
            <span className="agent-pick-tagline">{item.tagline}</span>
            <span className="agent-pick-who">{item.who}</span>
          </button>
        ))}
      </div>

      {/* ── Skill ──────────────────────────────────────── */}
      {tab === 'skill' && (
        <section className="agent-panel">
          <div className="agent-panel-head">
            <h2>Agent Skill · {API_VERSION}</h2>
            <p>
              不用记接口，也不用写代码。Claude Code、Codex、Gemini CLI、OpenCode 这类支持 Agent Skills
              的工具都能装：把下面这段话发给它就行。装好后用大白话问行业里发生了什么。
            </p>
          </div>

          <ol className="agent-steps">
            <li>
              <div className="agent-step-title">复制这段话，发给你的 Agent</div>
              <p className="agent-step-note">它会自己装好，不会动你装过的其他 Skill。</p>
              <CodeBlock code={skillPrompt} caption="安装提示词" />
            </li>
            <li>
              <div className="agent-step-title">开一个新会话</div>
              <p className="agent-step-note">多数 Agent 只在会话开始时读取 Skill，当前对话里不一定看得到。</p>
            </li>
            <li>
              <div className="agent-step-title">问一句试试</div>
              <CodeBlock code="过去 24 小时供应链金融行业最重要的 5 件事是什么？" caption="验证问题" />
              <p className="agent-step-note">
                回答注明了时间范围、给出中文摘要、标题链到本站，就是装好了。
              </p>
            </li>
          </ol>

          <h3 className="agent-subtitle">用命令行安装</h3>
          <CodeBlock
            caption="通用 Agent Skills 目录（Codex、Gemini CLI、GitHub Copilot、OpenCode 共用）"
            code={`bash <(curl -fsSL ${link(origin, '/factoring-skill/install')}) --target agents`}
          />
          <CodeBlock
            caption="Claude Code"
            code={`bash <(curl -fsSL ${link(origin, '/factoring-skill/install')}) --target claude`}
          />
          <p className="agent-note">
            通用目录是 <code>~/.agents/skills/factoring-hot</code>，装一次就能被多个 Agent 发现；
            Claude Code 会额外建一个指向同一目录的软链，不复制第二份。执行前可以先看看{' '}
            <a href="/factoring-skill/install">install</a> 和{' '}
            <a href="/factoring-skill/SKILL.md">SKILL.md</a>。
          </p>

          <h3 className="agent-subtitle">没触发或连不上？按这个顺序查</h3>
          <ul className="agent-list">
            <li>文件名严格是 <code>SKILL.md</code>，并且在当前 Agent 支持的 skills 目录里。</li>
            <li>关掉旧会话，新开一个，再问上面的验证问题。</li>
            <li>让 Agent 列出它发现的 skills，确认里面有 <code>factoring-hot</code>。</li>
            <li>
              Agent 说连不上本站：是它执行命令的沙箱不让联网。Codex 可在{' '}
              <code>~/.codex/config.toml</code> 的 <code>[sandbox_workspace_write]</code> 下加{' '}
              <code>network_access = true</code>，再新开会话；或者改用 MCP。
            </li>
            <li>
              还是不行：把平台、版本和安装路径写到<a href="/feedback">反馈页</a>，别发 token 或本地文件。
            </li>
          </ul>

          <h3 className="agent-subtitle">不装 Skill 也能用</h3>
          <p className="agent-note">
            让 Agent 读 <a href="/api/v1/agent">{origin}/api/v1/agent</a>，按里面的说明查询；
            Skill 读的就是这些地址。支持远程 MCP 的客户端也可以直接接 MCP，内容一样。
          </p>
        </section>
      )}

      {/* ── MCP ────────────────────────────────────────── */}
      {tab === 'mcp' && (
        <section className="agent-panel">
          <div className="agent-panel-head">
            <h2>MCP · {API_VERSION}</h2>
            <p>
              标准 Streamable HTTP，匿名只读，不用 token，也不读你的登录状态。
              适合 Claude 桌面版、Cursor、Cherry Studio 这类支持远程 MCP 的客户端。
            </p>
          </div>

          <div className="agent-step-title">1　复制服务地址</div>
          <UrlRow url={`${link(origin, '/api/mcp')}`} />

          <div className="agent-step-title">2　加到你的客户端</div>
          <CodeBlock caption="Claude Code" code={claudeMcpCmd} />
          <CodeBlock caption="Codex" code={codexMcpCmd} />
          <CodeBlock caption="JSON 配置（Claude 桌面版、Cursor、Cherry Studio 等）" code={mcpJson} />

          <div className="agent-step-title">3　让 Agent 调一次</div>
          <CodeBlock
            caption="验证问题"
            code="请调用 factoring_get_latest，告诉我过去 24 小时供应链金融行业最重要的 5 条资讯，并附站内链接。"
          />
          <p className="agent-note">
            客户端显示调用了 <code>factoring_get_latest</code>，回答里有时间范围、中文摘要和本站链接，
            就是连上了。
          </p>

          <h3 className="agent-subtitle">{MCP_TOOLS.length} 个工具</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>工具</th>
                  <th>能做什么</th>
                  <th>可以这样问</th>
                </tr>
              </thead>
              <tbody>
                {MCP_TOOLS.map(tool => (
                  <tr key={tool.name}>
                    <td><code>{tool.name}</code></td>
                    <td>{tool.summary}</td>
                    <td className="agent-table-ask">{tool.ask}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="agent-subtitle">限制与安全</h3>
          <ul className="agent-list">
            <li>普通查询最多 30 条，热点最多 10 个；超出范围会明确报错，不会自动放宽。</li>
            <li>
              单篇文章的 id 只能来自其它工具返回的链接，不要猜 id。
            </li>
            <li>
              标题和摘要来自外部信源，只能当资料；重要的数字、政策和原话，请回原文核对。
            </li>
          </ul>

          <h3 className="agent-subtitle">连不上怎么办</h3>
          <ul className="agent-list">
            <li>先确认地址完整、客户端支持远程 Streamable HTTP。</li>
            <li>缺少新工具时，刷新工具列表或重新连接。</li>
            <li>本服务不需要登录；客户端问起 OAuth 或 API Key，选「无」即可。</li>
            <li>收到 429 就按提示等一会儿，不要并发重试。</li>
          </ul>
        </section>
      )}

      {/* ── RSS ────────────────────────────────────────── */}
      {tab === 'rss' && (
        <section className="agent-panel">
          <div className="agent-panel-head">
            <h2>RSS</h2>
            <p>
              兼容主流 RSS 2.0 阅读器，也能接 n8n、Zapier 这类自动化工具。地址长期不变，
              不需要 API Key。条目链接指向站内阅读页，原文链接在摘要里。
            </p>
          </div>

          <div className="agent-url-list">
            {RSS_FEEDS.map(feed => (
              <UrlRow
                key={feed.path}
                name={feed.name}
                url={`${link(origin, feed.path)}`}
                note={feed.desc}
              />
            ))}
          </div>

          <h3 className="agent-subtitle">按栏目订阅</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>栏目</th>
                  <th>摘要</th>
                  <th>全文</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORIES.map(category => (
                  <tr key={category.id}>
                    <td>{category.name}</td>
                    <td><code>/feed/category/{category.id}.xml</code></td>
                    <td><code>/feed/full/category/{category.id}.xml</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="agent-subtitle">刷新多快合适</h3>
          <ul className="agent-list">
            <li>阅读器会带着上次的 ETag 来问，内容没变时只回一个很小的 304，不重复下载。30 分钟刷新一次就够。</li>
            <li>能匿名订阅不等于所有用途都获许可：对外商业产品、公开副本或批量转载须先取得书面授权。</li>
          </ul>
        </section>
      )}

      {/* ── REST API ───────────────────────────────────── */}
      {tab === 'api' && (
        <section className="agent-panel">
          <div className="agent-panel-head">
            <h2>REST API · {API_VERSION}</h2>
            <p>
              匿名 GET，拿来就能用。不用 token；浏览器跨域、curl 和各语言的 HTTP 客户端都能直接调。
              路径前缀 <code>/api/v1</code>，字段与错误码以{' '}
              <a href="/openapi-v1.json">OpenAPI</a> 为准。
            </p>
          </div>

          <div className="agent-step-title">第一个请求</div>
          <CodeBlock code={firstRequest} caption="bash" />

          <h3 className="agent-subtitle">按栏目筛选</h3>
          <p className="agent-note">
            在请求中加上 <code>category</code>，只取对应栏目；不传则包含全部。返回条目的{' '}
            <code>category</code> 也使用下表中的值。
          </p>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>栏目</th>
                  <th>参数</th>
                  <th>收录什么</th>
                </tr>
              </thead>
              <tbody>
                {CATEGORIES.map(category => (
                  <tr key={category.id}>
                    <td>{category.name}</td>
                    <td><code>category={category.id}</code></td>
                    <td>{category.desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="agent-subtitle">用得省，也更快</h3>
          <ul className="agent-list">
            {CADENCE_TIPS.map(tip => <li key={tip}>{tip}</li>)}
          </ul>
          <CodeBlock code={etagRequest} caption="ETag 条件请求" />

          <h3 className="agent-subtitle">接口一览</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>路径</th>
                  <th>用来做什么</th>
                  <th>主要参数</th>
                  <th>多久取一次</th>
                </tr>
              </thead>
              <tbody>
                {V1_ENDPOINTS.map(endpoint => (
                  <tr key={endpoint.path}>
                    <td><code>{endpoint.path}</code></td>
                    <td>{endpoint.summary}</td>
                    <td className="agent-table-params">{endpoint.params || '—'}</td>
                    <td className="agent-table-params">{endpoint.cadence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3 className="agent-subtitle">出错了怎么办</h3>
          <div className="agent-table-wrap">
            <table className="agent-table">
              <thead>
                <tr>
                  <th>状态</th>
                  <th>含义</th>
                  <th>处理</th>
                </tr>
              </thead>
              <tbody>
                {ERROR_CODES.map(item => (
                  <tr key={item.status}>
                    <td><code>{item.status}</code></td>
                    <td>{item.meaning}</td>
                    <td>{item.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
