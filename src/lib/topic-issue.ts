/**
 * 主题追踪的第二层归类：把「单条/少信源」的行业动态按议题聚合。
 *
 * 为什么需要这一层
 * ----------------
 * topic_clusters 只把「同一事件、多家媒体报道」折在一起。保理是垂直行业，
 * 一天里真正被两家以上媒体同时报道的事件往往只有 1~2 件，所以只按多信源
 * 出话题，页面永远只有一两条。这里改用「同一议题、多条独立动态」的口径，
 * 但必须和「多信源热点」分开表述，不能把单篇报道包装成热点。
 *
 * 原则：能用规则处理的绝不用模型。规则命中顺序自上而下，第一个命中即归组。
 */

export interface TopicIssueMeta {
  key: string;
  name: string;
  note: string;
}

interface TopicIssueRule extends TopicIssueMeta {
  pattern: RegExp;
}

/**
 * 规则顺序即优先级：越具体的议题越靠前。
 * 例如「保理协会召开出海合规研讨会」应先命中「跨境」，而不是被泛化的「保理」吃掉。
 */
export const TOPIC_ISSUE_RULES: TopicIssueRule[] = [
  {
    key: 'leasing-rule',
    name: '融资租赁监管新规',
    note: '金租与商租的监管办法、配套解读及租赁物管理口径',
    pattern: /融资租赁业务管理办法|金融租赁公司|租赁物(评估|管理|范围|适格)|融资租赁公司监督|售后回租/,
  },
  {
    key: 'factoring-rating',
    name: '保理监管评级与分类监管',
    note: '各地金融管理局对商业保理公司的监管评级、名单与分类结果',
    pattern: /监管评级|分类监管|评级(结果|办法|C级)|C级(（含）)?以上/,
  },
  {
    key: 'cross-border',
    name: '跨境保理与出海',
    note: '跨境/离岸保理、出口信保、企业出海配套的供应链金融服务',
    pattern: /跨境|离岸|出海|一带一路|境外|外资|自贸|出口信保|国际保理/,
  },
  {
    key: 'scf',
    name: '供应链金融与资产证券化',
    note: '供应链票据、应收账款 ABS/ABN、电子债权凭证等业务创新',
    pattern: /供应链金融|供应链票据|供票|资产证券化|ABS|ABN|应收账款(融资|证券化|流转)|电子(债权)?凭证/,
  },
  {
    key: 'dispute',
    name: '争议解决与司法裁判',
    note: '保理/融资租赁纠纷的诉讼焦点、裁判思路与风控清单',
    pattern: /纠纷|诉讼|判决|裁定|仲裁|追索权|法院|司法|执行异议/,
  },
  {
    key: 'policy',
    name: '地方政策与产业扶持',
    note: '地方政府与园区围绕设备更新、重点产业的融资租赁/保理支持措施',
    pattern: /若干措施|实施方案|行动方案|行动清单|奖励|补贴|专项(资金|政策)|支持.*(发展|创新|升级)|通知/,
  },
  {
    key: 'research',
    name: '行业研究与模式解读',
    note: '业务模式、风险特征与政策演变的研究与深度解读',
    pattern: /研究|探析|浅析|观察|思考|方法论|价值分析|模式(分析|研究)|政策解读|解读系列|合规要点/,
  },
  {
    key: 'events',
    name: '会议论坛与行业组织',
    note: '行业协会、论坛、研讨会与会员动态',
    // 不用裸「协会」：交易商协会发布的 ABS 业务消息属于供应链金融，不该落在这里。
    pattern: /协会动态|会员动态|论坛|研讨会|研修|培训班|沙龙|峰会|年会|理事会|专委会|百强|会员|党支部|座谈/,
  },
  {
    key: 'leasing-biz',
    name: '融资租赁业务一线',
    note: '租赁公司落地的新业务、授信与合作案例',
    pattern: /融资租赁|租赁|金租/,
  },
  {
    key: 'factoring-biz',
    name: '保理业务动态',
    note: '保理公司的业务落地、服务实体与经营动态',
    pattern: /保理/,
  },
];

export const FALLBACK_ISSUE: TopicIssueMeta = {
  key: 'other',
  name: '行业其他动态',
  note: '暂未归入上述议题的单条行业信息',
};

/**
 * 栏目名本身就是分类信号：公众号推文常以「【协会动态】」「【会员动态】」开头，
 * 这类标题正文里往往顺带写满「供应链金融」「跨境」等业务词，若按关键词先匹配，
 * 会被误归进业务议题。先认栏目名，保持「组织动态」口径一致。
 */
const ORG_NEWS_PREFIX = /^[\s·•\-|]*[【\[（(]?\s*(协会动态|会员动态)/;

/** 一条标题属于哪个议题（永远有返回值）。 */
export function classifyIssue(title: string | null | undefined): string {
  const text = (title || '').trim();
  if (!text) return FALLBACK_ISSUE.key;
  if (ORG_NEWS_PREFIX.test(text)) return 'events';
  for (const rule of TOPIC_ISSUE_RULES) {
    if (rule.pattern.test(text)) return rule.key;
  }
  return FALLBACK_ISSUE.key;
}

export function issueMeta(key: string): TopicIssueMeta {
  const found = TOPIC_ISSUE_RULES.find(rule => rule.key === key);
  if (found) return { key: found.key, name: found.name, note: found.note };
  return FALLBACK_ISSUE;
}

export interface IssueMember {
  /** 议题内的一条动态（对应一个事件簇的主报道） */
  clusterId: string;
  articleId: string;
  title: string;
  source: string | null;
  pubDate: string | null;
  score: number | null;
  sourceCount: number;
}

export interface IssueGroup extends TopicIssueMeta {
  members: IssueMember[];
  maxScore: number;
}

export interface TopicGroupingInput extends IssueMember {
  /** 用哪段文字做关键词判定，缺省用标题 */
  classifyText?: string;
}

/**
 * 按议题归组。
 * - 默认每一条可归类的动态都单独成议题（哪怕只有 1 条）：页面按条数排序，
 *   读者一眼能看到「这个议题目前有几条动态」，而不是被悄悄并进一个「其他」堆。
 * - 只有完全匹配不上任何规则的标题才汇总进「行业其他动态」，永远排在最后。
 * - minMembers 可调高，用于只保留「已被多条动态印证」的议题。
 */
export function groupByIssue(items: TopicGroupingInput[], options?: { minMembers?: number }): IssueGroup[] {
  const minMembers = options?.minMembers ?? 1;
  const buckets = new Map<string, IssueMember[]>();

  for (const item of items) {
    const key = classifyIssue(item.classifyText || item.title);
    const member: IssueMember = {
      clusterId: item.clusterId,
      articleId: item.articleId,
      title: item.title,
      source: item.source,
      pubDate: item.pubDate,
      score: item.score,
      sourceCount: item.sourceCount,
    };
    const list = buckets.get(key) || [];
    list.push(member);
    buckets.set(key, list);
  }

  const sortMembers = (list: IssueMember[]) =>
    [...list].sort(
      (a, b) =>
        (b.score || 0) - (a.score || 0) ||
        String(b.pubDate || '').localeCompare(String(a.pubDate || ''))
    );

  const groups: IssueGroup[] = [];
  const leftovers: IssueMember[] = [];

  for (const [key, members] of buckets) {
    if (key === FALLBACK_ISSUE.key) {
      leftovers.push(...members);
      continue;
    }
    if (members.length < minMembers) {
      leftovers.push(...members);
      continue;
    }
    groups.push({
      ...issueMeta(key),
      members: sortMembers(members),
      maxScore: Math.max(...members.map(m => m.score || 0)),
    });
  }

  groups.sort(
    (a, b) => b.members.length - a.members.length || b.maxScore - a.maxScore
  );

  if (leftovers.length > 0) {
    groups.push({
      ...FALLBACK_ISSUE,
      members: sortMembers(leftovers),
      maxScore: Math.max(...leftovers.map(m => m.score || 0)),
    });
  }

  return groups;
}
