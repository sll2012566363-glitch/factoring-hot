export type RegionTier = 'core' | 'active' | 'strategic' | 'national';

export type RegionSource = {
  name: string;
  url: string;
};

export type Region = {
  id: string;
  name: string;
  short: string;
  cluster: string;
  tier: RegionTier;
  description: string;
  why: string;
  keywords: string[];
  sources: RegionSource[];
};

/**
 * 区域按“行业组织密度 + 监管活跃度 + 业务体量”做编辑判断，不宣称官方排名。
 * core：协会与业务双密集；active：有省级/市级行业组织或明确产业带；
 * strategic：跨境或丝路场景，当前资讯量不一定大，但值得持续观察。
 */
export const REGIONS: Region[] = [
  {
    id: 'national',
    name: '全国',
    short: '全国',
    cluster: '全国',
    tier: 'national',
    description: '全国性监管、司法与市场信号',
    why: '八部门供应链金融新政、最高法裁判规则、全国业务量数据，是所有区域判断的共同背景。',
    keywords: [],
    sources: [
      { name: '中国人民银行', url: 'http://www.pbc.gov.cn' },
      { name: '国家金融监督管理总局', url: 'https://www.nfra.gov.cn' },
      { name: '最高人民法院', url: 'https://www.court.gov.cn' },
    ],
  },
  {
    id: 'beijing',
    name: '北京',
    short: '京',
    cluster: '京津冀',
    tier: 'core',
    description: '央企总部、供应链金融平台与监管机构集中',
    why: '央企商业保理与供应链平台总部密集，监管口径和央企采购/付款政策从这里外溢到全国。',
    keywords: ['北京', '北京市', '中关村', '亦庄', '海淀区', '朝阳区', '西城区', '丰台区'],
    sources: [{ name: '北京商业保理协会', url: 'http://www.bjfac.cn/' }],
  },
  {
    id: 'tianjin',
    name: '天津',
    short: '津',
    cluster: '京津冀',
    tier: 'core',
    description: '“中国商业保理之都”，自贸区与东疆集聚',
    why: '全国第一家省级商业保理行业自律组织所在地，自贸区、东疆片区和央企产业系保理公司密集。',
    keywords: ['天津', '天津市', '滨海新区', '东疆', '天津自贸区', '于家堡'],
    sources: [{ name: '天津市商业保理协会', url: 'http://www.tcfa.org.cn/' }],
  },
  {
    id: 'shanghai',
    name: '上海',
    short: '沪',
    cluster: '长三角',
    tier: 'core',
    description: '国际金融中心，浦东与临港先行先试',
    why: '商业保理发源地之一，同业公会、监管沙箱、跨境保理与离岸金融场景都在这里先行。',
    keywords: ['上海', '上海市', '浦东', '临港', '陆家嘴', '黄浦区', '虹口区', '上海自贸区'],
    sources: [{ name: '上海市商业保理同业公会', url: 'http://www.shanghaiscfa.com/' }],
  },
  {
    id: 'shenzhen',
    name: '深圳',
    short: '深',
    cluster: '大湾区',
    tier: 'core',
    description: '前海商业保理与供应链金融集聚区',
    why: '前海深港合作区、跨境电商和科技供应链场景密集，深圳市商业保理协会是全国最活跃的地方协会之一。',
    keywords: ['深圳', '深圳市', '前海', '福田区', '南山区', '宝安区', '河套'],
    sources: [{ name: '深圳市商业保理协会', url: 'https://szsyblxh.org.cn/' }],
  },
  {
    id: 'guangzhou',
    name: '广州',
    short: '穗',
    cluster: '大湾区',
    tier: 'core',
    description: '南沙自贸片区与商贸供应链',
    why: '南沙的大宗贸易、汽车与跨境电商供应链，给保理提供了真实交易场景。',
    keywords: ['广州', '广州市', '南沙', '天河区', '越秀区', '黄埔区'],
    sources: [{ name: '广州市商业保理行业协会', url: 'http://www.gzsyblxh.org.cn/' }],
  },
  {
    id: 'guangdong',
    name: '广东',
    short: '粤',
    cluster: '大湾区',
    tier: 'active',
    description: '东莞、佛山、珠海制造业供应链',
    why: '制造业密集、外贸企业多，应收账款和订单融资需求稳定，省级协会覆盖广深之外的城市。',
    keywords: ['广东', '广东省', '东莞', '佛山', '珠海', '横琴', '惠州', '中山'],
    sources: [{ name: '广东省商业保理协会', url: 'https://www.syblxh.org.cn/' }],
  },
  {
    id: 'jiangsu',
    name: '江苏',
    short: '苏',
    cluster: '长三角',
    tier: 'core',
    description: '南京与制造业强省的供应链金融',
    why: '省级协会、保理纠纷调解工作室和长三角商业保理联盟都在江苏有实质动作，制造业应收账款基础厚。',
    keywords: ['江苏', '江苏省', '南京', '无锡', '常州', '南通', '扬州', '泰州'],
    sources: [],
  },
  {
    id: 'suzhou',
    name: '苏州',
    short: '苏',
    cluster: '长三角',
    tier: 'active',
    description: '制造业与城投供应链保理',
    why: '江苏第一家市级商业保理协会所在地，制造业园区和城投供应链场景集中。',
    keywords: ['苏州', '苏州市', '昆山', '张家港', '苏州工业园区', '吴中区'],
    sources: [],
  },
  {
    id: 'zhejiang',
    name: '浙江',
    short: '浙',
    cluster: '长三角',
    tier: 'active',
    description: '杭州数字经济与宁波港口供应链',
    why: '电商、数字贸易和港口物流发达，供应链金融科技与数据资产场景活跃。',
    keywords: ['浙江', '浙江省', '杭州', '宁波', '温州', '嘉兴', '义乌', '舟山'],
    sources: [],
  },
  {
    id: 'chongqing',
    name: '重庆',
    short: '渝',
    cluster: '成渝',
    tier: 'core',
    description: '西部金融中心与陆海新通道',
    why: '西部金融中心、两江新区和陆海新通道，带来跨境物流与大宗贸易的保理需求。',
    keywords: ['重庆', '重庆市', '两江新区', '西部陆海新通道', '江北区', '渝北区'],
    sources: [{ name: '重庆市商业保理行业协会', url: 'http://www.ccfa.vip/' }],
  },
  {
    id: 'chengdu',
    name: '成都',
    short: '蓉',
    cluster: '成渝',
    tier: 'active',
    description: '中西部供应链金融协会与产业园区',
    why: '中西部首家供应链金融协会所在地，协会下设商业保理专业委员会，覆盖电子信息与装备制造供应链。',
    keywords: ['成都', '成都市', '四川', '四川省', '天府新区', '高新区'],
    sources: [],
  },
  {
    id: 'wuhan',
    name: '武汉',
    short: '汉',
    cluster: '中部',
    tier: 'active',
    description: '中部融资租赁与商业保理行业组织',
    why: '2025 年成立市级融资租赁和商业保理行业协会，中部基建、汽车与光电子供应链是主要场景。',
    keywords: ['武汉', '武汉市', '湖北', '湖北省', '光谷', '江汉区'],
    sources: [],
  },
  {
    id: 'xian',
    name: '西安',
    short: '陕',
    cluster: '西北',
    tier: 'active',
    description: '西北商业保理行业组织与丝路起点',
    why: '2025 年成立省级商业保理行业协会，能源、装备制造与跨境班列场景值得持续跟踪。',
    keywords: ['西安', '西安市', '陕西', '陕西省', '西咸新区', '咸阳'],
    sources: [{ name: '陕西省委金融办', url: 'https://fsa.shaanxi.gov.cn/' }],
  },
  {
    id: 'qingdao',
    name: '青岛',
    short: '青',
    cluster: '沿海',
    tier: 'active',
    description: '港口贸易与商业保理专委会',
    why: '港口大宗贸易、上合示范区和海洋经济，给应收账款与仓单融资提供场景；市金融业联合会设商业保理专委会。',
    keywords: ['青岛', '青岛市', '山东', '山东省', '上合示范区', '西海岸新区'],
    sources: [{ name: '青岛市地方金融管理局', url: 'http://jrb.qingdao.gov.cn/' }],
  },
  {
    id: 'xinjiang',
    name: '新疆',
    short: '新',
    cluster: '西北',
    tier: 'strategic',
    description: '丝路通道、霍尔果斯与跨境保理',
    why: '面向中亚的跨境贸易和霍尔果斯口岸，适合观察跨境保理、应收账款跨境转让与风险定价。',
    keywords: ['新疆', '乌鲁木齐', '霍尔果斯', '喀什', '丝绸之路经济带', '中亚', '自贸试验区'],
    sources: [{ name: '新疆维吾尔自治区地方金融管理局', url: 'https://jrjgj.xinjiang.gov.cn/' }],
  },
  {
    id: 'hainan',
    name: '海南',
    short: '琼',
    cluster: '沿海',
    tier: 'strategic',
    description: '自贸港与跨境资金流动',
    why: '自贸港的跨境资金、离岸贸易和税收政策，是跨境保理与再保理的模式试验场。',
    keywords: ['海南', '海南省', '海口', '三亚', '自贸港', '洋浦', '博鳌'],
    sources: [{ name: '海南省委金融办', url: 'https://jrj.hainan.gov.cn/' }],
  },
  {
    id: 'xiamen',
    name: '厦门',
    short: '闽',
    cluster: '沿海',
    tier: 'active',
    description: '自贸片区与跨境贸易',
    why: '自贸片区、跨境电商和对台贸易，产生大量小额高频的应收账款融资需求。',
    keywords: ['厦门', '厦门市', '福建', '福建省', '自贸片区', '象屿'],
    sources: [],
  },
];

export const REGION_BY_ID = new Map(REGIONS.map((region) => [region.id, region]));

export const REGION_PRIORITY: Record<string, number> = {
  shenzhen: 100,
  guangzhou: 95,
  suzhou: 90,
  shanghai: 85,
  beijing: 80,
  tianjin: 75,
  chongqing: 70,
  jiangsu: 65,
  zhejiang: 60,
  guangdong: 55,
  chengdu: 50,
  wuhan: 45,
  xian: 40,
  qingdao: 35,
  xiamen: 30,
  hainan: 25,
  xinjiang: 20,
  national: 0,
};

/** 地方协会/地方金融管理局信源 → 区域。仅作为正文未命中时的兜底。 */
export const SOURCE_REGION: Record<string, string> = {
  // 地方协会
  'shanghai-scfa': 'shanghai',
  'shenzhen-scfa': 'shenzhen',
  'guangdong-scfa': 'guangdong',
  'guangzhou-scfa': 'guangzhou',
  'beijing-scfa': 'beijing',
  'tianjin-scfa': 'tianjin',
  // 地方金融管理局 / 省委金融办
  'shanghai-finance': 'shanghai',
  'tianjin-fa': 'tianjin',
  'wuhan-finance': 'wuhan',
  'shaanxi-fsa': 'xian',
  'xinjiang-jrj': 'xinjiang',
  'qingdao-jrj': 'qingdao',
  'hainan-jrj': 'hainan',
  // 2026-12-02 新增的省市两级金融办：不补这张表，这些源的稿子只能靠
  // 标题关键词命中区域，命不中就一律落进"全国"，地方资讯等于白采。
  'beijing-jrj': 'beijing',
  'shenzhen-jrj': 'shenzhen',
  'guangzhou-jrj': 'guangzhou',
  'jiangsu-jrj': 'jiangsu',
  'zhejiang-jrj': 'zhejiang',
  'chongqing-jrj': 'chongqing',
  'sichuan-jrj': 'chengdu',
  'hubei-jrj': 'wuhan',
};

const NATIONAL_SIGNALS = ['全国', '国务院', '人民银行', '金融监管总局', '最高人民法院', '八部门', '多部门'];

export function detectRegions(text: string, sourceId?: string): string[] {
  const normalized = (text || '').replace(/\s+/g, '');
  const matched = REGIONS.filter((region) => region.id !== 'national')
    .filter((region) => region.keywords.some((keyword) => normalized.includes(keyword)))
    .map((region) => region.id)
    .sort((a, b) => (REGION_PRIORITY[b] || 0) - (REGION_PRIORITY[a] || 0));

  if (matched.length > 0) return matched;

  const sourceRegion = sourceId ? SOURCE_REGION[sourceId] : undefined;
  if (sourceRegion) return [sourceRegion];

  if (NATIONAL_SIGNALS.some((signal) => normalized.includes(signal))) return ['national'];
  return ['national'];
}

export function regionName(id: string): string {
  return REGION_BY_ID.get(id)?.name || '全国';
}

export function regionLabel(ids: string[] | undefined): string {
  const list = (ids || []).filter((id) => id !== 'national');
  if (list.length === 0) return '全国';
  return list.slice(0, 2).map(regionName).join(' / ');
}
