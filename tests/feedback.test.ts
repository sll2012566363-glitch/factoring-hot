import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  countByStatus,
  describeFeedbackStatus,
  describeWaiting,
  isOpen,
  pagePath,
  shortCategory,
  resolveNote,
  sortForReview,
  waitingDays,
  FEEDBACK_STATUSES,
} from '../src/lib/feedback';
import { FEEDBACK_REASONS } from '../src/lib/feedback-reasons';

describe('describeFeedbackStatus', () => {
  it('三种状态都有中文名与色调', () => {
    assert.equal(describeFeedbackStatus('open').label, '待处理');
    assert.equal(describeFeedbackStatus('open').tone, 'red');
    assert.equal(describeFeedbackStatus('handled').label, '已处理');
    assert.equal(describeFeedbackStatus('ignored').label, '不处理');
  });

  it('三种状态都必须覆盖到——库里 check 约束就是这三个值', () => {
    for (const status of FEEDBACK_STATUSES) {
      assert.notEqual(describeFeedbackStatus(status).label, status, `${status} 没有中文名`);
    }
  });

  it('没见过的状态原样回显，不吞成「未知」', () => {
    assert.equal(describeFeedbackStatus('archived').label, 'archived');
  });

  it('null 走兜底', () => {
    assert.equal(describeFeedbackStatus(null).label, '未知');
  });
});

describe('isOpen', () => {
  it('缺省视为待处理（老数据没这列时不能凭空算已处理）', () => {
    assert.equal(isOpen(null), true);
    assert.equal(isOpen(undefined), true);
    assert.equal(isOpen(''), true);
  });

  it('已处理/不处理都不算待处理', () => {
    assert.equal(isOpen('handled'), false);
    assert.equal(isOpen('ignored'), false);
    assert.equal(isOpen('open'), true);
  });
});

describe('shortCategory', () => {
  it('六个长分类名都能映射成短名', () => {
    for (const reason of FEEDBACK_REASONS) {
      const short = shortCategory(reason);
      assert.notEqual(short, reason, `分类「${reason}」没有短名`);
      assert.ok(short.length <= 8, `短名「${short}」超过 8 字`);
    }
  });

  it('已知分类的具体映射', () => {
    assert.equal(shortCategory(FEEDBACK_REASONS[0]), '信源收录');
    assert.equal(shortCategory(FEEDBACK_REASONS[5]), '其他');
  });

  it('短名不重复——筛选器里两个分类同名会分不清', () => {
    const shorts = FEEDBACK_REASONS.map((r) => shortCategory(r));
    assert.equal(new Set(shorts).size, shorts.length);
  });

  it('未知分类按 8 字截断加省略号', () => {
    assert.equal(shortCategory('这是一条从来没见过的很长的分类名字'), '这是一条从来没见…');
  });

  it('短分类名原样返回，不截断', () => {
    assert.equal(shortCategory('其他问题'), '其他问题');
  });

  it('空值给出「未分类」而不是空串', () => {
    assert.equal(shortCategory(''), '未分类');
    assert.equal(shortCategory(null), '未分类');
  });
});

describe('pagePath', () => {
  it('去掉域名与查询串', () => {
    assert.equal(
      pagePath('https://factoring-hot-news.app.workbuddy.host/feedback?sharecode=TBE5HLSLE2'),
      '/feedback'
    );
  });

  it('根路径保留斜杠', () => {
    assert.equal(pagePath('https://example.com/'), '/');
    assert.equal(pagePath('https://example.com'), '/');
  });

  it('去掉尾部斜杠', () => {
    assert.equal(pagePath('https://example.com/article/123/'), '/article/123');
  });

  it('空值给占位', () => {
    assert.equal(pagePath(null), '—');
    assert.equal(pagePath('  '), '—');
  });

  it('解析不了的地址原样退回，不外抛', () => {
    assert.equal(pagePath('not a url'), 'not a url');
  });
});

describe('waitingDays / describeWaiting', () => {
  const now = Date.parse('2026-12-03T12:00:00+08:00');

  it('按天向下取整', () => {
    assert.equal(waitingDays('2026-12-03T11:00:00+08:00', now), 0);
    assert.equal(waitingDays('2026-12-02T13:00:00+08:00', now), 0);
    assert.equal(waitingDays('2026-12-02T11:00:00+08:00', now), 1);
    assert.equal(waitingDays('2026-11-30T12:00:00+08:00', now), 3);
  });

  it('未来时间不返回负数', () => {
    assert.equal(waitingDays('2026-12-10T12:00:00+08:00', now), 0);
  });

  it('时间无效返回 null 而不是 NaN', () => {
    assert.equal(waitingDays('not-a-date', now), null);
    assert.equal(waitingDays(null, now), null);
  });

  it('待处理的说「等了多少天」', () => {
    assert.equal(describeWaiting('open', '2026-12-03T11:00:00+08:00', now), '今天提交');
    assert.equal(describeWaiting('open', '2026-12-02T11:00:00+08:00', now), '已等 1 天');
    assert.equal(describeWaiting('open', '2026-11-30T12:00:00+08:00', now), '已等 3 天');
  });

  it('已处理的不说等了几天——已经结束了，再说会让人以为还欠着', () => {
    assert.equal(describeWaiting('handled', '2026-11-30T12:00:00+08:00', now), '—');
    assert.equal(describeWaiting('ignored', '2026-11-30T12:00:00+08:00', now), '—');
  });

  it('时间坏掉时给可读占位', () => {
    assert.equal(describeWaiting('open', 'not-a-date', now), '时间未知');
  });
});

describe('countByStatus', () => {
  it('分类计数', () => {
    const counts = countByStatus([
      { status: 'open' },
      { status: 'open' },
      { status: 'handled' },
      { status: 'ignored' },
    ]);
    assert.deepEqual(counts, { total: 4, open: 2, handled: 1, ignored: 1 });
  });

  it('缺 status 的算待处理（不能悄悄消失）', () => {
    const counts = countByStatus([{}]);
    assert.equal(counts.total, 1);
    assert.equal(counts.open, 1);
  });

  it('未知状态的计入总数但不进任何分项，差值看得见', () => {
    const counts = countByStatus([{ status: 'archived' }]);
    assert.equal(counts.total, 1);
    assert.equal(counts.open + counts.handled + counts.ignored, 0);
  });

  it('空表全 0', () => {
    assert.deepEqual(countByStatus([]), { total: 0, open: 0, handled: 0, ignored: 0 });
  });
});

describe('sortForReview', () => {
  it('待处理在前，同类按时间倒序', () => {
    const rows = [
      { id: 1, status: 'handled', created_at: '2026-12-03T10:00:00+08:00' },
      { id: 2, status: 'open', created_at: '2026-12-01T10:00:00+08:00' },
      { id: 3, status: 'open', created_at: '2026-12-02T10:00:00+08:00' },
      { id: 4, status: 'ignored', created_at: '2026-12-04T10:00:00+08:00' },
    ];
    assert.deepEqual(sortForReview(rows).map((r) => r.id), [3, 2, 4, 1]);
  });

  it('不改原数组——React state 里直接排会踩坑', () => {
    const rows = [{ id: 1, status: 'handled', created_at: '2026-12-03T10:00:00+08:00' }];
    const copy = sortForReview(rows);
    assert.notEqual(copy, rows);
    assert.equal(rows[0].id, 1);
  });
});

describe('resolveNote', () => {
  it('没编辑过就沿用原备注——否则点一下按钮备注就没了', () => {
    assert.equal(resolveNote(undefined, '重复提交'), '重复提交');
  });

  it('编辑过用编辑后的', () => {
    assert.equal(resolveNote('改过的备注', '重复提交'), '改过的备注');
  });

  it('清空输入框应该真的清空，不能被原备注顶回来', () => {
    assert.equal(resolveNote('', '重复提交'), '');
  });

  it('本来就没有备注也不编辑，提交空值', () => {
    assert.equal(resolveNote(undefined, null), null);
  });
});
