import test from 'node:test';
import assert from 'node:assert/strict';

import {
  API_VERSION,
  CATEGORIES,
  CATEGORY_LABELS,
  MCP_TOOLS,
  RSS_FEEDS,
  V1_ENDPOINTS,
  originFromHeaders,
} from '../src/lib/agent-config';
import { periodSections } from '../src/lib/report-shape';

test('接口清单：路径统一在 /api/v1 下且不重复', () => {
  const paths = V1_ENDPOINTS.map(e => e.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const path of paths) assert.match(path, /^\/api\/v1\//);
});

test('接口清单：每项都有用途与频率（页面上不能出现空白单元格）', () => {
  for (const endpoint of V1_ENDPOINTS) {
    assert.ok(endpoint.summary.trim().length > 0, `${endpoint.path} 缺少说明`);
    assert.ok(endpoint.cadence.trim().length > 0, `${endpoint.path} 缺少频率`);
  }
});

test('MCP 工具名唯一且带命名空间前缀', () => {
  const names = MCP_TOOLS.map(t => t.name);
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^factoring_[a-z_]+$/);
});

test('RSS 地址不重复，且都指向 feed 路径', () => {
  const paths = RSS_FEEDS.map(f => f.path);
  assert.equal(new Set(paths).size, paths.length);
  for (const path of paths) assert.match(path, /^\/feed/);
});

test('栏目与标签一一对应', () => {
  assert.equal(CATEGORIES.length, Object.keys(CATEGORY_LABELS).length);
  for (const category of CATEGORIES) {
    assert.equal(CATEGORY_LABELS[category.id], category.name);
  }
});

test('版本号形如 x.y.z', () => {
  assert.match(API_VERSION, /^\d+\.\d+\.\d+$/);
});

test('originFromHeaders：优先取反向代理头', () => {
  const headers = new Headers({ 'x-forwarded-host': 'factoring-hot.vercel.app', 'x-forwarded-proto': 'https' });
  assert.equal(originFromHeaders(headers), 'https://factoring-hot.vercel.app');
});

test('originFromHeaders：本地开发自动用 http', () => {
  const headers = new Headers({ host: 'localhost:3013' });
  assert.equal(originFromHeaders(headers), 'http://localhost:3013');
});

test('originFromHeaders：没有 host 时退回默认站点', () => {
  assert.match(originFromHeaders(new Headers()), /^https?:\/\//);
});

test('periodSections：五列压成数组，空板块跳过', () => {
  const report = {
    section_frontier_interpretation: { articles: [{ id: 'a', title: '甲' }] },
    section_industry_model: { articles: [] },
    section_regulatory_news: {
      articles: [{ id: 'b', title: '乙' }],
      subsections: [{ articles: [{ id: 'c', title: '丙' }] }],
    },
    section_dispute_resolution: null,
    section_normative_documents: undefined,
  };

  const sections = periodSections(report);
  assert.deepEqual(sections.map(s => s.name), ['前沿解读', '监管政策']);
  assert.equal(sections[0].articles.length, 1);
  // 子栏目里的文章也要算进所属板块
  assert.equal(sections[1].articles.length, 2);
  assert.deepEqual(sections[1].articles.map(a => a.id), ['b', 'c']);
});

test('periodSections：空报告返回空数组，不抛错', () => {
  assert.deepEqual(periodSections(null), []);
  assert.deepEqual(periodSections({}), []);
});
