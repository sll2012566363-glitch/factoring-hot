import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIssue, groupByIssue, issueMeta } from '../src/lib/topic-issue';

test('监管评级类标题归入保理监管评级议题', () => {
  assert.equal(
    classifyIssue('[媒体报道]《广西壮族自治区商业保理公司监管评级与分类监管办法（试行）》印发及政策解读'),
    'factoring-rating'
  );
  assert.equal(
    classifyIssue('2025年度广东省（不含深圳）商业保理公司监管评级C级（含）以上机构'),
    'factoring-rating'
  );
});

test('金租新规与配套解读归入融资租赁监管新规', () => {
  assert.equal(
    classifyIssue('国家金融监督管理总局关于印发《金融租赁公司融资租赁业务管理办法》的通知'),
    'leasing-rule'
  );
  assert.equal(
    classifyIssue('· 《金融租赁公司融资租赁业务管理办法》解读系列（一）：铸锚——租赁'),
    'leasing-rule'
  );
  assert.equal(classifyIssue('· 租赁物评估的方法选择：监管依据、方法前提与资产类型适配'), 'leasing-rule');
});

test('栏目名优先：协会动态/会员动态走行业组织，不被正文业务词带偏', () => {
  assert.equal(
    classifyIssue('【会员动态】中广核租赁荣获“最佳央企领军企业”“供应链金融产品创新奖”'),
    'events'
  );
  assert.equal(
    classifyIssue('· 【协会动态】聚焦出海合规，护航稳健发展——深圳市融资租赁行业协会'),
    'events'
  );
});

test('跨境出海优先于泛化的保理关键词', () => {
  assert.equal(
    classifyIssue('国机保理落地首单跨境池保理业务 金融活水赋能共建“一带一路”高质量发展'),
    'cross-border'
  );
  assert.equal(
    classifyIssue('北京经济技术开发区《关于推进新质出海塑造开放发展新格局的实施方案（2026—2028年）》：围绕出口信保、保税融资租赁和商业保理等搭配多样化供应链金融服务产品'),
    'cross-border'
  );
});

test('保理纠纷进入争议解决，而不是保理业务动态', () => {
  assert.equal(
    classifyIssue('从应收账款真实性到追索权：保理纠纷的诉讼焦点与合同审核清单'),
    'dispute'
  );
});

test('论坛与协会动态归入会议论坛与行业组织', () => {
  assert.equal(classifyIssue('第五届商业保理发展论坛暨商业保理百强汇在津举行'), 'events');
  assert.equal(classifyIssue('70家单位加入！中贷协扩围后迎来首批会员'), 'events');
});

test('无法归类时落到兜底议题，不抛错', () => {
  assert.equal(classifyIssue(''), 'other');
  assert.equal(classifyIssue(null), 'other');
  assert.equal(classifyIssue('随便一句没有关键词的标题'), 'other');
  assert.equal(issueMeta('other').name, '行业其他动态');
});

test('默认每条可归类动态都成议题，单条议题也照实展示', () => {
  const groups = groupByIssue([
    {
      clusterId: 'c1',
      articleId: 'a1',
      title: '深圳市英威腾电气公司拟开展不超2亿元融资租赁业务',
      score: 30,
      source: '乙',
      pubDate: '2026-12-02',
      sourceCount: 1,
    },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, 'leasing-biz');
  assert.equal(groups[0].members.length, 1);
});

test('minMembers=2 时单条动态并入兜底组，不单独成议题', () => {
  const items = [
    {
      clusterId: 'c1',
      articleId: 'a1',
      title: '《金融租赁公司融资租赁业务管理办法》解读系列（二）：定向',
      score: 31,
      source: '甲',
      pubDate: '2026-12-01',
      sourceCount: 1,
    },
    {
      clusterId: 'c2',
      articleId: 'a2',
      title: '《金融租赁公司融资租赁业务管理办法》解读系列（三）：衔接与传导',
      score: 48,
      source: '甲',
      pubDate: '2026-12-01',
      sourceCount: 1,
    },
    {
      clusterId: 'c3',
      articleId: 'a3',
      title: '深圳市英威腾电气公司拟开展不超2亿元融资租赁业务',
      score: 30,
      source: '乙',
      pubDate: '2026-12-02',
      sourceCount: 1,
    },
  ];

  const groups = groupByIssue(items, { minMembers: 2 });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].key, 'leasing-rule');
  assert.equal(groups[0].members.length, 2);
  // 组内按分数从高到低
  assert.equal(groups[0].members[0].articleId, 'a2');
  // 零散条目落到最后一个兜底组
  assert.equal(groups[1].key, 'other');
  assert.equal(groups[1].members.length, 1);
  assert.equal(groups[1].members[0].articleId, 'a3');
});

test('无法归类的标题进兜底组，且兜底组排在最后', () => {
  const groups = groupByIssue([
    { clusterId: 'o1', articleId: 'o1', title: '一条没有任何关键词的行业简讯', score: 99, source: 's', pubDate: '2026-12-02', sourceCount: 1 },
    { clusterId: 'p1', articleId: 'p1', title: '天津市金融支持智能机器人产业创新发展若干措施', score: 22, source: 's', pubDate: '2026-11-28', sourceCount: 1 },
  ]);
  assert.equal(groups[groups.length - 1].key, 'other');
  assert.equal(groups[0].key, 'policy');
});

test('话题归类：研讨会走会议论坛，交易商协会的 ABS 消息走供应链金融', () => {
  assert.equal(
    classifyIssue('（12月17-18）上海+线上同步直播：融资租赁资产管理与不良资产处置实务操作专题研讨会'),
    'events'
  );
  assert.equal(
    classifyIssue('交易商协会：支持依托先进制造业开展供应链应收账款、供票资产证券化'),
    'scf'
  );
  assert.equal(classifyIssue('【会员动态】中广核租赁荣获“最佳央企领军企业”'), 'events');
});

test('议题之间按条数排序，条数相同按最高分排序', () => {
  const groups = groupByIssue([
    ...['甲一', '甲二', '甲三'].map((t, i) => ({
      clusterId: `l${i}`,
      articleId: `l${i}`,
      title: `融资租赁业务管理办法解读（${t}）`,
      score: 10,
      source: 's',
      pubDate: '2026-12-01',
      sourceCount: 1,
    })),
    ...['乙一', '乙二'].map((t, i) => ({
      clusterId: `e${i}`,
      articleId: `e${i}`,
      title: `商业保理发展论坛${t}`,
      score: 90,
      source: 's',
      pubDate: '2026-12-01',
      sourceCount: 1,
    })),
  ]);

  assert.equal(groups[0].key, 'leasing-rule');
  assert.equal(groups[0].members.length, 3);
  assert.equal(groups[1].key, 'events');
});

test('minMembers 可调，用于放宽或收紧议题门槛', () => {
  const items = [
    {
      clusterId: 'c1',
      articleId: 'a1',
      title: '深圳市英威腾电气公司拟开展不超2亿元融资租赁业务',
      score: 30,
      source: '乙',
      pubDate: '2026-12-02',
      sourceCount: 1,
    },
  ];
  assert.equal(groupByIssue(items)[0].key, 'leasing-biz');
  assert.equal(groupByIssue(items, { minMembers: 2 }).length, 1);
  assert.equal(groupByIssue(items, { minMembers: 2 })[0].key, 'other');
});
