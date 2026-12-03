import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PAGE_SIZE,
  PAGE_SIZES,
  clampPage,
  describePage,
  hasNext,
  hasPrev,
  offsetOf,
  pageCount,
  pageWindow,
} from '../src/lib/paging';

describe('offsetOf', () => {
  it('第 1 页从 0 开始', () => {
    assert.equal(offsetOf(1, 25), 0);
    assert.equal(offsetOf(2, 25), 25);
    assert.equal(offsetOf(3, 10), 20);
  });

  it('非法页码/页大小当第 1 页、每页 1 条，不产生负 offset', () => {
    // 负 offset 在 SQL 里会直接报错，不能在客户端漏出去
    assert.equal(offsetOf(0, 25), 0);
    assert.equal(offsetOf(-5, 25), 0);
    assert.equal(offsetOf(2, 0), 1);
  });
});

describe('pageCount', () => {
  it('整除时不多出一个空页', () => {
    assert.equal(pageCount(50, 25), 2);
    assert.equal(pageCount(100, 25), 4);
  });

  it('有余数时向上取整', () => {
    assert.equal(pageCount(51, 25), 3);
    assert.equal(pageCount(1, 25), 1);
  });

  it('空列表也是 1 页——「第 1 / 1 页 · 0 条」比「第 1 / 0 页」好读', () => {
    assert.equal(pageCount(0, 25), 1);
    assert.equal(pageCount(-3, 25), 1);
  });

  it('页大小非法时按 1 条算，不会除以 0 得到 Infinity', () => {
    assert.equal(pageCount(10, 0), 10);
  });
});

describe('clampPage', () => {
  it('越界往后夹到最后一页', () => {
    assert.equal(clampPage(9, 30, 25), 2);
  });

  it('小于 1 夹到第 1 页', () => {
    assert.equal(clampPage(0, 30, 25), 1);
  });

  it('正常范围内原样返回', () => {
    assert.equal(clampPage(2, 60, 25), 2);
  });

  it('删掉最后一页最后一条后页码不会停在空页', () => {
    // 26 条 → 2 页；删到 25 条后只剩 1 页，停在第 2 页会看到空表格
    assert.equal(clampPage(2, 25, 25), 1);
  });
});

describe('pageWindow', () => {
  it('首末页区间', () => {
    assert.deepEqual(pageWindow(1, 68, 25), [1, 25]);
    assert.deepEqual(pageWindow(2, 68, 25), [26, 50]);
    assert.deepEqual(pageWindow(3, 68, 25), [51, 68]);
  });

  it('整除时最后一页不留空', () => {
    assert.deepEqual(pageWindow(2, 50, 25), [26, 50]);
  });

  it('空列表返回 [0, 0]，不返回 [1, 0] 这种读起来像出错的区间', () => {
    assert.deepEqual(pageWindow(1, 0, 25), [0, 0]);
  });

  it('页码越界时按夹取后的页码算', () => {
    assert.deepEqual(pageWindow(99, 68, 25), [51, 68]);
  });
});

describe('describePage', () => {
  it('常规文案', () => {
    assert.equal(describePage(2, 68, 25), '第 2 / 3 页 · 26–50 / 68 条');
  });

  it('空列表文案明确', () => {
    assert.equal(describePage(1, 0, 25), '第 1 / 1 页 · 共 0 条');
  });

  it('页码越界时显示夹取后的页码，不显示 9 / 3', () => {
    assert.equal(describePage(9, 68, 25), '第 3 / 3 页 · 51–68 / 68 条');
  });
});

describe('hasPrev / hasNext', () => {
  it('第 1 页没有上一页', () => {
    assert.equal(hasPrev(1, 68, 25), false);
    assert.equal(hasPrev(2, 68, 25), true);
  });

  it('最后一页没有下一页', () => {
    assert.equal(hasNext(3, 68, 25), false);
    assert.equal(hasNext(2, 68, 25), true);
  });

  it('只有一页时两边都没有', () => {
    assert.equal(hasPrev(1, 10, 25), false);
    assert.equal(hasNext(1, 10, 25), false);
  });

  it('越界页码反映的是夹取后的状态', () => {
    assert.equal(hasNext(99, 68, 25), false);
  });
});

describe('常量', () => {
  it('默认页大小在可选列表里', () => {
    assert.ok((PAGE_SIZES as readonly number[]).includes(DEFAULT_PAGE_SIZE));
  });

  it('页大小递增且都是正数', () => {
    const sizes = [...PAGE_SIZES];
    assert.deepEqual(sizes, [...sizes].sort((a, b) => a - b));
    assert.ok(sizes.every(s => s > 0));
  });
});
