import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountExport, exportFileName } from '../src/lib/account-export';
import type { ArticleFavoriteRow, ArticleLikeRow, ArticleViewRow, Profile } from '../src/lib/cloud';

const NOW = Date.parse('2026-12-03T04:00:00Z');

const profile: Profile = {
  user_id: 'EchhGXFadSANiCSaVim2wQ',
  display_name: '张三',
  email: 'zhang@example.com',
  phone: '',
  org: '某保理公司',
  role: 'member',
  status: 'active',
  created_at: '2026-11-01T00:00:00.000Z',
  last_seen_at: '2026-12-03T03:00:00.000Z',
};

const like: ArticleLikeRow = {
  id: 1,
  owner_id: 'EchhGXFadSANiCSaVim2wQ',
  article_id: 'a-1',
  article_title: '商业保理合同效力认定',
  created_at: '2026-12-01T02:00:00.000Z',
};

const favorite: ArticleFavoriteRow = {
  id: 3,
  owner_id: 'EchhGXFadSANiCSaVim2wQ',
  article_id: 'a-3',
  article_title: '融资性贸易的司法认定',
  created_at: '2026-12-02T08:00:00.000Z',
};

const view: ArticleViewRow = {
  id: 2,
  owner_id: 'EchhGXFadSANiCSaVim2wQ',
  session_id: 's-1',
  article_id: 'a-2',
  article_title: '应收账款转让登记要点',
  source_name: '保理研究中心',
  path: '/article/a-2',
  referrer: '',
  created_at: '2026-12-02T02:00:00.000Z',
};

describe('buildAccountExport', () => {
  it('账号、点赞、阅读三块都映射到固定字段', () => {
    const payload = buildAccountExport(profile, [like], [view], [], NOW);
    assert.equal(payload.schemaVersion, '2');
    assert.equal(payload.exportedAt, '2026-12-03T04:00:00.000Z');
    assert.equal(payload.account.displayName, '张三');
    assert.equal(payload.account.org, '某保理公司');
    assert.equal(payload.counts.likes, 1);
    assert.equal(payload.counts.views, 1);
    assert.equal(payload.likes[0].articleId, 'a-1');
    assert.equal(payload.views[0].sourceName, '保理研究中心');
  });

  it('不导出 owner_id / session_id 这类内部标识', () => {
    const payload = buildAccountExport(profile, [like], [view], [], NOW);
    const serialized = JSON.stringify(payload);
    assert.ok(!serialized.includes('EchhGXFadSANiCSaVim2wQ'));
    assert.ok(!serialized.includes('s-1'));
  });

  it('档案还没加载出来时给空串，不抛错', () => {
    const payload = buildAccountExport(null, [], [], [], NOW);
    assert.equal(payload.account.displayName, '');
    assert.equal(payload.account.role, '');
    assert.deepEqual(payload.counts, { favorites: 0, likes: 0, views: 0 });
  });

  it('说明里写明不含他人数据与审计记录', () => {
    const payload = buildAccountExport(profile, [], [], [], NOW);
    assert.ok(payload.note.includes('不含他人数据'));
    assert.ok(payload.note.includes('审计'));
  });
});

describe('exportFileName', () => {
  it('用北京时间日期命名', () => {
    assert.equal(exportFileName(Date.parse('2026-12-02T20:00:00Z')), '供应链金融HOT-我的数据-20261203.json');
  });

  it('UTC 下午仍属当天', () => {
    assert.equal(exportFileName(Date.parse('2026-12-03T04:00:00Z')), '供应链金融HOT-我的数据-20261203.json');
  });
});

describe('buildAccountExport · 收藏', () => {
  it('收藏单独计数、单独成块，不和点赞混在一起', () => {
    const payload = buildAccountExport(profile, [like], [view], [favorite], NOW);
    assert.equal(payload.counts.favorites, 1);
    assert.equal(payload.counts.likes, 1);
    assert.equal(payload.favorites.length, 1);
    assert.equal(payload.favorites[0].articleId, 'a-3');
    assert.equal(payload.favorites[0].articleTitle, '融资性贸易的司法认定');
  });

  it('不传收藏时按空数组处理，不产出 undefined', () => {
    const payload = buildAccountExport(profile, [like], [view], undefined, NOW);
    assert.deepEqual(payload.favorites, []);
    assert.equal(payload.counts.favorites, 0);
  });
});
