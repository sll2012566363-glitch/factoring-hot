import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIBRARY_SECTIONS,
  MAX_QUERY_LENGTH,
  applyLibraryParams,
  readPage,
  readQuery,
  readSection,
} from '../src/lib/library-params';

describe('readSection', () => {
  it('白名单内的分类原样返回', () => {
    for (const id of LIBRARY_SECTIONS) {
      assert.equal(readSection(id), id);
    }
  });

  it('白名单外、空值、乱写的都当作「全部」', () => {
    for (const raw of [null, undefined, '', 'unknown', 'FRONTIER', 'frontier2', '0']) {
      assert.equal(readSection(raw), null);
    }
  });
});

describe('readPage', () => {
  it('大于 1 的整数照用', () => {
    assert.equal(readPage('2'), 2);
    assert.equal(readPage('16'), 16);
  });

  it('第一页与非法值一律归为 1', () => {
    for (const raw of [null, undefined, '', '1', '0', '-3', '2.5', 'abc', 'NaN', 'Infinity']) {
      assert.equal(readPage(raw), 1);
    }
  });
});

describe('readQuery', () => {
  it('去掉首尾空白', () => {
    assert.equal(readQuery('  保理  '), '保理');
  });

  it('空值返回空串', () => {
    assert.equal(readQuery(null), '');
    assert.equal(readQuery(undefined), '');
    assert.equal(readQuery('   '), '');
  });

  it('超长关键词截断在 MAX_QUERY_LENGTH 内', () => {
    const long = '保'.repeat(200);
    assert.equal(readQuery(long).length, MAX_QUERY_LENGTH);
  });
});

describe('applyLibraryParams', () => {
  it('把三个筛选键写进查询串', () => {
    const next = applyLibraryParams(new URLSearchParams(), {
      query: '保理',
      section: 'regulatory',
      page: 3,
    });
    assert.equal(next.get('q'), '保理');
    assert.equal(next.get('category'), 'regulatory');
    assert.equal(next.get('page'), '3');
  });

  it('第一页不写 page，空搜索不写 q，全部不写 category', () => {
    const next = applyLibraryParams(new URLSearchParams(), { query: '', section: null, page: 1 });
    assert.equal(next.toString(), '');
  });

  it('保留站点通行参数（sharecode 不能丢，丢了会被踢出分享会话）', () => {
    const next = applyLibraryParams(new URLSearchParams('sharecode=ABC123'), {
      query: '保理',
      section: null,
      page: 1,
    });
    assert.equal(next.get('sharecode'), 'ABC123');
    assert.equal(next.get('q'), '保理');
  });

  it('清空搜索会把旧的 q 删掉，不留空值', () => {
    const next = applyLibraryParams(new URLSearchParams('q=融资租赁&category=frontier'), {
      query: '',
      section: null,
      page: 1,
    });
    assert.equal(next.get('q'), null);
    assert.equal(next.get('category'), null);
    assert.equal(next.toString(), '');
  });

  it('不改动传入的 URLSearchParams 实例', () => {
    const current = new URLSearchParams('q=旧词');
    applyLibraryParams(current, { query: '新词', section: null, page: 1 });
    assert.equal(current.get('q'), '旧词');
  });
});
