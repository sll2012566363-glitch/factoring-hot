/**
 * 规则兜底评分（LLM 不可用时的降级通道）
 *
 * 背景：评分的唯一上游是外部 LLM（StepFun/DeepSeek 等）。该通道一旦不可用
 * （账号未实名、配额耗尽、网络阻断），会出现连锁失效——文章无分 → 聚类只
 * 处理有分文章 → 事件流与日报全部停在最后一次成功评分的日期。抓取本身不
 * 依赖 LLM，数据一直在进，但站点看不到新内容。
 *
 * 本模块提供确定性兜底：用主题信号、业务词、监管/司法/规范词与信源权威度
 * 估算五维分，保持与 LLM 评分相同的输出契约（五维各 0-20、总分=五维之和），
 * 但：
 *   1. 以 scoring_method='rule' 落库（该枚举值数据库已预留），绝不冒充 LLM 评分；
 *   2. 发布线高于 LLM（见 content-policy 的 HEURISTIC_PUBLISH_MIN_SCORE），
 *      宁可留在 pending 等 LLM 恢复后重评，也不把噪音放进主信息流；
 *   3. 不生成摘要——摘要必须来自原文，规则无法保证不失真。
 *
 * 设计原则与 cluster-events 一致：能用确定性代码处理的，不交给模型。
 */
import { matchesCandidateTopic, matchesTopicSignal } from '@/lib/relevance';

export interface HeuristicArticle {
  title: string;
  content?: string | null;
  excerpt?: string | null;
  source_id?: string | null;
  category?: string | null;
  priority?: string | null;
  weight?: number | null;
}

export interface HeuristicDimensions {
  frontier: number;
  industry_model: number;
  regulatory: number;
  dispute: number;
  normative: number;
}

export interface HeuristicScore {
  score: number;
  dimensions: HeuristicDimensions;
  /** 恒为空串：摘要只能来自原文，规则生成会失真，交由上游保留原摘要。 */
  excerpt: string;
  reason: string;
  /** 命中的规则清单，供人工审计分数据以成立的依据。 */
  signals: string[];
}

const clamp20 = (value: number): number => Math.max(0, Math.min(20, Math.round(value)));

// ── 词表 ────────────────────────────────────────────────

/**
 * 业务词按"词根"分组计分：保理公司 / 保理业务 / 商业保理 本质是同一个概念，
 * 逐词累加会让标题党式的同义堆叠白拿满分（实测"专家观点"类文章仅靠三个
 * 保理近义词就拿到 12 分业务分，而模型只给 8 分）。每个词根只计一次。
 */
const BUSINESS_ROOTS: Array<{ root: string; terms: string[] }> = [
  {
    root: '保理',
    terms: ['商业保理', '银行保理', '保理公司', '保理业务', '保理合同', '保理融资', '保理纠纷',
      '明保理', '暗保理', '反向保理', '再保理', '有追索权', '无追索权', '保理资产', '保理市场'],
  },
  {
    root: '供应链金融',
    terms: ['供应链金融', '供应链融资', '供应链ABS', '保理ABS', '供应链票据'],
  },
  {
    root: '应收账款',
    terms: ['应收账款融资', '应收账款转让', '应收账款质押', '动产融资统一登记', '中登网'],
  },
  {
    root: '融资租赁',
    terms: ['融资租赁', '金融租赁', '售后回租', '租赁物', '租赁资产', '直租', '经营性租赁'],
  },
];

/** 业务动作：能看到真实交易落地，而非纯观点或纯政策解读。 */
const TRANSACTION_TERMS = [
  '首单', '首笔', '落地', '获批', '过会', '发行', '成功发行', '签约', '增资', '投放',
  '资产支持专项计划', 'ABN', '资产支持票据', '储架', '注册额度', '成交', '上线运行',
];

/** 科技与平台实践：保理/供应链业务的数字化载体。 */
const TECH_PRACTICE_TERMS = [
  '区块链', '数字化', '线上化', '智能风控', '电子凭证', '多级流转', '平台上线',
  '系统对接', '直连', '数据资产', '大模型', '人工智能', '自动化', 'e信', '电子债权凭证',
];

/** 分析性表述：独立判断、深度拆解或专业解释。 */
const ANALYTIC_TERMS = [
  '解读', '分析', '深度', '研判', '穿透', '拆解', '观察', '趋势', '复盘', '逻辑',
  '本质', '背后', '辨析', '评论', '社论', '圆桌', '访谈', '思考', '启示',
];

/** 研究性产出。 */
const RESEARCH_TERMS = ['白皮书', '研究报告', '蓝皮书', '指数报告', '调研报告', '年度报告', '行业报告', '测算'];

/** 监管主体。 */
const REGULATOR_TERMS = [
  '中国人民银行', '人民银行', '央行', '国家金融监督管理总局', '金融监管总局', '银保监',
  '证监会', '国资委', '商务部', '财政部', '发展改革委', '发改委', '外汇局',
  '地方金融管理局', '地方金融监督管理局', '市场监管总局', '最高人民法院',
];

/** 监管动作。 */
const REGULATORY_ACTION_TERMS = [
  '印发', '发布', '出台', '修订', '征求意见', '公告', '通知', '通报', '处罚', '罚单',
  '取消', '规范', '整治', '约谈', '备案', '专项检查', '现场检查', '窗口指导', '试点',
];

/** 监管文号：出现文号基本可确认是规范性文件本身或其直接解读。 */
const DOC_NUMBER_RE = /[〔\[［(（]\s*20\d{2}\s*[〕\]］)）]\s*\d+\s*号|\d{1,3}号文|银发|金发|银保监发|国办发|国资发|发改财金/;

/** 司法与争议。 */
const DISPUTE_TERMS = [
  '判决', '裁定', '判例', '裁判', '法院', '仲裁', '诉讼', '起诉', '应诉', '执行',
  '审理', '终审', '一审', '二审', '再审', '纠纷', '争议', '违约', '逾期', '拖欠',
  '败诉', '胜诉', '典型案例', '指导案例', '追偿', '坏账', '暴雷', '诈骗', '虚假贸易',
  '融资性贸易', '空转', '走单', '风险事件',
];

/** 案号，例如 (2024)沪74民终123号。 */
const CASE_NUMBER_RE = /[（(]\s*20\d{2}\s*[）)]\s*[\u4e00-\u9fa5]{1,6}\d{0,3}[民行刑商执破][\u4e00-\u9fa5]{0,4}\d+\s*号/;

/** 可执行的规范文本。 */
const NORMATIVE_TERMS = [
  '管理办法', '暂行办法', '实施细则', '实施细则', '指引', '细则', '规范', '团体标准',
  '国家标准', '行业标准', '司法解释', '指导意见', '负面清单', '操作规则', '业务规则',
  '自律规则', '登记办法', '信息披露规则', '登记规则',
];

/**
 * 非资讯类内容：标题里带业务主体词（"融资租赁公司"）但正文是事务性公告，
 * 没有可读的行业信息。这类必须早退，否则会被业务词表抬成高分——实测
 * 招聘公告在旧规则下能拿到 30+ 分。
 */
const NON_EDITORIAL_RE = /(招聘|诚聘|招募|招标|中标|比选|询价|采购公告|更正公告|结果公告|废标|流标|竞谈|磋商公告|会议通知|报名通知|迁址|更名公告|招聘公告)/;

/**
 * 程序性工作通知："关于开展××年度监管评级工作的通知"这类文件只说明流程，
 * 不含规则实体。仍属行业信息，但价值远低于规范性文件，得分需大幅折减。
 */
const PROCEDURAL_NOTICE_RE = /(关于开展.{0,24}(工作|检查|评级|报送|申报|备案)的(通知|函)|关于报送|关于组织|关于做好.{0,20}的(通知|函)|年度报告.{0,6}通知|信息报送|填报.{0,6}通知)/;

/** 名单/评选/榜单：行业活动记录，不是业务或监管信息。 */
const LISTICLE_RE = /(名单|名录|榜单|大奖|评选|颁奖|揭晓|获奖|入围|公示名单|评级结果|考核结果|评价结果|排名)/;

/** 观点型内容：有看法但通常不含新事实，与"前沿判断"不同层。 */
const OPINION_RE = /(专家观点|访谈|对话|专访|圆桌|致辞|演讲|观点|视点|大家谈)/;

// ── 辅助 ────────────────────────────────────────────────

function countHits(text: string, terms: string[]): string[] {
  const hits: string[] = [];
  for (const term of terms) {
    if (text.includes(term)) hits.push(term);
  }
  return hits;
}

function plainText(value?: string | null): string {
  return (value || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** 权威信源等级：政府/协会/交易所属于一手信息，监管与规范维度可信度更高。 */
function authorityBonus(article: HeuristicArticle): number {
  const sourceId = article.source_id || '';
  const priority = article.priority || '';
  let bonus = 0;
  if (priority === 'T1') bonus += 2;
  else if (priority === 'T1.5') bonus += 1;
  // 官方站点（source_id 多为机构缩写，此处以 priority 为主，category 辅助）
  if (article.category === 'policy') bonus += 1;
  if (/^(pbc|nfra|csrc|sasac|mofcom|mof|ndrc|safe|cfae|scfax|shcfa|szcfa)/.test(sourceId)) bonus += 2;
  return Math.min(4, bonus);
}

// ── 主逻辑 ──────────────────────────────────────────────

export function scoreHeuristic(article: HeuristicArticle): HeuristicScore {
  const title = (article.title || '').trim();
  const body = plainText(article.content || '');
  const excerpt = plainText(article.excerpt || '');
  // 标题权重最高，其次开篇 800 字（导语与结论常在首页），再补正文全长中的
  // 硬指标。避免长文里偶然出现的监管词把维度抬满。
  const head = body.slice(0, 800);
  const full = `${title} ${excerpt} ${body}`;
  const signalText = `${title} ${excerpt} ${head}`;

  const signals: string[] = [];
  const dims: HeuristicDimensions = {
    frontier: 0, industry_model: 0, regulatory: 0, dispute: 0, normative: 0,
  };

  // ① 事务性公告早退：招聘、招标、会议通知即使通篇都是业务主体名称，也不
  //    是可读的行业信息，不应占用信息流。
  if (NON_EDITORIAL_RE.test(title)) {
    return {
      score: 0,
      dimensions: { frontier: 0, industry_model: 0, regulatory: 0, dispute: 0, normative: 0 },
      excerpt: '',
      reason: '规则评分：标题为招聘/招标/公告类事务性内容，不属于行业资讯。',
      signals: ['事务性公告'],
    };
  }

  // ② 相关性闸门：核心业务信号缺失时只保留极低分，交由策略层拒绝或留待重评。
  //    判定用全文而非仅开头——深度分析常在中后段才落到"应收账款转让"这类
  //    业务表述上。实测只截前 800 字，会把 78 分的穿透式审查拆解误判为无关。
  const core = matchesTopicSignal(`${title} ${excerpt} ${body}`);
  const candidate = matchesCandidateTopic(`${title} ${excerpt} ${head}`);
  if (!core) {
    const lowScore = candidate && title ? 4 : 0;
    return {
      score: lowScore,
      dimensions: { frontier: 0, industry_model: lowScore, regulatory: 0, dispute: 0, normative: 0 },
      excerpt: '',
      reason: candidate
        ? '规则评分：仅命中宽泛行业关联词，未出现保理/供应链金融/租赁业务核心表述，暂不入信息流，待模型复核。'
        : '规则评分：标题与正文均无保理、供应链金融或融资租赁业务信号。',
      signals: candidate ? ['宽泛行业关联'] : [],
    };
  }

  // ③ 业务维度：按词根计分，同义词堆叠只算一次
  const hitRoots = BUSINESS_ROOTS.filter(({ terms }) => terms.some(term => signalText.includes(term)));
  if (hitRoots.length > 0) {
    dims.industry_model += Math.min(12, hitRoots.length * 4);
    signals.push(`业务领域:${hitRoots.map(r => r.root).join('/')}`);
  }
  const transactionHits = countHits(signalText, TRANSACTION_TERMS);
  if (transactionHits.length > 0) {
    dims.industry_model += Math.min(6, transactionHits.length * 3);
    signals.push(`交易:${transactionHits.slice(0, 3).join('/')}`);
  }
  const techHits = countHits(full, TECH_PRACTICE_TERMS);
  if (techHits.length > 0) {
    dims.industry_model += Math.min(4, techHits.length * 2);
  }
  dims.industry_model = clamp20(dims.industry_model);

  // ③ 前沿维度
  // 观点类文章（专家观点/访谈/圆桌）标题几乎必带分析词，但"有观点"不等于
  // 前沿判断——实测模型对这类只给 8 分上下。故压低分析词权重，前沿分主要
  // 由硬数据与篇幅支撑。
  const analyticHits = countHits(title, ANALYTIC_TERMS);
  if (analyticHits.length > 0) {
    dims.frontier += Math.min(5, analyticHits.length * 2);
    signals.push(`分析:${analyticHits.slice(0, 3).join('/')}`);
  }
  const researchHits = countHits(full, RESEARCH_TERMS);
  if (researchHits.length > 0) {
    dims.frontier += Math.min(5, researchHits.length * 3);
    signals.push(`研究:${researchHits.join('/')}`);
  }
  // 硬数据：百分比、亿元/万亿、同比环比。要求出现在正文里，且至少两处，
  // 避免单一口径数字（如"规模 10 亿"这类宣传语）被当成数据分析。
  const dataMatches = full.match(/\d+(?:\.\d+)?\s*%|亿元|万亿|同比|环比|百分点/g) || [];
  if (dataMatches.length >= 4) { dims.frontier += 5; signals.push('数据指标充分'); }
  else if (dataMatches.length >= 2) { dims.frontier += 3; signals.push('含数据指标'); }
  // 篇幅：有独立展开的论证才谈得上前沿判断
  if (body.length >= 2000) { dims.frontier += 4; }
  else if (body.length >= 800) { dims.frontier += 2; }
  dims.frontier = clamp20(dims.frontier);

  // ④ 监管维度
  const regulatorHits = countHits(signalText, REGULATOR_TERMS);
  const actionHits = countHits(signalText, REGULATORY_ACTION_TERMS);
  if (regulatorHits.length > 0) {
    dims.regulatory += Math.min(8, 5 + regulatorHits.length);
    signals.push(`监管主体:${regulatorHits.slice(0, 3).join('/')}`);
  }
  if (actionHits.length > 0) {
    dims.regulatory += Math.min(6, actionHits.length * 2);
    if (regulatorHits.length > 0 && dims.regulatory >= 6) signals.push('监管动作明确');
  }
  if (DOC_NUMBER_RE.test(signalText)) {
    dims.regulatory += 6;
    signals.push('监管文号');
  }
  dims.regulatory += authorityBonus(article);
  dims.regulatory = clamp20(dims.regulatory);

  // ⑤ 争议维度
  const disputeHits = countHits(signalText, DISPUTE_TERMS);
  if (disputeHits.length > 0) {
    dims.dispute += Math.min(12, disputeHits.length * 3);
    signals.push(`争议词:${disputeHits.slice(0, 4).join('/')}`);
  }
  if (CASE_NUMBER_RE.test(full)) {
    dims.dispute += 6;
    signals.push('含案号');
  }
  dims.dispute = clamp20(dims.dispute);

  // ⑥ 规范维度：必须出现"可执行的规则文本"表述，单纯的"通知""公告"不算。
  const normativeHits = countHits(signalText, NORMATIVE_TERMS);
  if (normativeHits.length > 0) {
    dims.normative += Math.min(12, normativeHits.length * 5);
    signals.push(`规范文本:${normativeHits.slice(0, 3).join('/')}`);
  }
  // 规范文件通常由监管/协会发布，信源权威度直接提升该维度可信度。
  if (normativeHits.length > 0) dims.normative += authorityBonus(article);
  dims.normative = clamp20(dims.normative);

  // ⑦ 程序性通知与名单评选：仍属行业信息，但价值远低于规范性文件与真实
  // 交易实践，得分必须折减，否则"关于开展监管评级工作的通知"会与《管理办法》
  // 全文解读同分（实测旧规则在此处给到 38 分，模型只给 6 分）。
  if (PROCEDURAL_NOTICE_RE.test(title)) {
    dims.regulatory = Math.round(dims.regulatory * 0.4);
    dims.frontier = Math.round(dims.frontier * 0.4);
    dims.normative = Math.round(dims.normative * 0.4);
    signals.push('程序性通知折减');
  }
  if (LISTICLE_RE.test(title)) {
    dims.frontier = Math.round(dims.frontier * 0.3);
    dims.industry_model = Math.round(dims.industry_model * 0.5);
    signals.push('名单评选折减');
  }
  if (OPINION_RE.test(title)) {
    dims.frontier = Math.round(dims.frontier * 0.4);
    signals.push('观点型内容折减');
  }

  // ⑧ 内容质量兜底：正文过短（仅标题+导语）时，压缩所有维度。
  // 这类文章按 content-quality 判定本就不是 full，无法进主信息流；这里压分
  // 是为了让分数与"仅凭标题推测"的置信度一致，避免虚高。
  if (body.length < 300) {
    for (const key of Object.keys(dims) as Array<keyof HeuristicDimensions>) {
      dims[key] = Math.round(dims[key] * 0.6);
    }
    signals.push('正文偏短已折减');
  }

  const score = Object.values(dims).reduce((sum, value) => sum + value, 0);
  const tier = score >= 40 ? '多维度深度内容' : score >= 25 ? '重点行业内容' : '行业动态';
  const reason = `规则评分（LLM 通道不可用时的降级结果，待恢复后重评）：${tier}，篇幅 ${body.length} 字${
    signals.length ? `，判定依据为 ${signals.slice(0, 5).join('、')}` : ''
  }。`;

  return { score, dimensions: dims, excerpt: '', reason, signals };
}
