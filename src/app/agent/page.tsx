import { headers } from 'next/headers';
import Link from 'next/link';
import AppShell from '@/components/AppShell';
import AgentTabs from '@/components/agent/AgentTabs';
import { API_VERSION, originFromHeaders } from '@/lib/agent-config';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Agent 接入 · 供应链金融 HOT',
  description: 'Skill、MCP、RSS、REST API 四种方式接入供应链金融行业资讯，匿名只读，无需 API Key。',
};

const RESOURCES = [
  { name: 'llms.txt', desc: '给大模型读的站点说明', path: '/llms.txt' },
  { name: 'Agent 使用说明', desc: 'Agent 读了就能查，Skill 用的也是它', path: '/api/v1/agent' },
  { name: 'OpenAPI 3.1', desc: `REST API 的完整定义 · ${API_VERSION}`, path: '/openapi-v1.json' },
  { name: 'Skill 完整包', desc: '安装说明与全部文件', path: '/factoring-skill/README.md' },
  { name: '版本与端点索引', desc: '机器可读的服务发现', path: '/api/v1/version' },
];

export default async function AgentPage() {
  const headerList = await headers();
  const origin = originFromHeaders(headerList);

  return (
    <AppShell>
      <header className="page-intro">
        <p className="page-eyebrow">Agent access</p>
        <h1 className="page-title">把行业情报，接进你的 Agent。</h1>
        <p className="page-description">
          Skill、MCP、RSS、API 四种方式读的是同一份数据：精选、热点、日报、周报和月报。
          按你手上的工具挑一种就行，全部匿名只读，不用注册，也不用 API Key。
        </p>
        <div className="agent-status">
          <span className="agent-chip agent-chip-ok">服务正常</span>
          <span className="agent-chip">版本 {API_VERSION}</span>
          <span className="agent-chip">匿名只读 · 无需 Key</span>
          <span className="agent-chip agent-chip-quiet">旧接口 /api/public/* 仍可用，建议改用 /api/v1</span>
        </div>
      </header>

      <AgentTabs origin={origin} />

      <section className="agent-resources">
        <div className="agent-resources-head">
          <h2>接入资源</h2>
          <span>机器可读，都可以直接复制给别人</span>
        </div>
        <div className="agent-resource-grid">
          {RESOURCES.map(item => (
            <a key={item.path} href={item.path} className="agent-resource">
              <span className="agent-resource-name">{item.name}</span>
              <span className="agent-resource-desc">{item.desc}</span>
            </a>
          ))}
        </div>
      </section>

      <section className="agent-help">
        <h2>没接上？</h2>
        <p>
          把平台、版本和报错写在<Link href="/feedback">反馈页</Link>，别发 token 或本地文件。
          也可以直接看<a href="/about">关于本站</a>里的口径与信源说明，先确认是不是内容本身没有你要的那一类。
        </p>
      </section>
    </AppShell>
  );
}
