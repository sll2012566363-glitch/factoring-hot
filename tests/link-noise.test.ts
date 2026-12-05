import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TITLE_LEN,
  MIN_TITLE_LEN,
  matchesNoisePattern,
  noisePatternSource,
} from '../src/lib/link-noise';

/**
 * 这批规则的代价是不对称的：
 * 误杀一条真文章，没人会发现（列表里少一行而已）；
 * 漏放一条导航文字，它会一路进候选池、评分、榜单，最后人工删。
 * 所以两边都写用例，重点是「真标题不许被误杀」。
 */

const REAL_TITLES = [
  '关于启动2026年非金融企业债务融资工具承销业务相关会员申请从事承销相关业务市场评价的公告',
  '渤海银行获准接入上海票交所供应链票据平台 成为天津首家获准银行',
  '信用沿链生长 活水滴灌末梢 ——杭州银行北京分行以反向保理服务智能装备产业链',
  '从205号文到新办法：从“野蛮生长”到“有规可依”',
  '融资租赁常见法律风险识别与体系化防范——以“名实不符”争议与',
  '湖北：在合规前提下有序盘活交通领域存量资产',
  '深港通开通十周年 资本市场双向开放稳步前行',
];

describe('link-noise：导航与模板串不能当文章', () => {
  it('栏目名整串命中', () => {
    for (const title of ['信息公开报表', '信息公开年报', '政府信息公开年报', '网站年度报表']) {
      assert.equal(matchesNoisePattern(title, '/xx/index.html'), true, title);
    }
  });

  it('模板占位符命中（大汉 JCMS 未渲染）', () => {
    assert.equal(matchesNoisePattern('{{title}}', '/art/2026/…'), true);
    assert.equal(matchesNoisePattern("{{formatDate pubDate 'MM'}}", '/art/…'), true);
  });

  it('公众号登录页文案命中', () => {
    for (const title of ['找回账号或密码', '小程序开发文档', '扫码登录']) {
      assert.equal(matchesNoisePattern(title, 'https://mp.weixin.qq.com/'), true, title);
    }
  });

  it('通用导航命中', () => {
    assert.equal(matchesNoisePattern('联系我们', '/contact.html'), true);
    assert.equal(matchesNoisePattern('网站地图', '/map.html'), true);
  });

  it('资源文件命中', () => {
    assert.equal(matchesNoisePattern('logo', '/images/logo.png'), true);
  });
});

describe('link-noise：真文章一条都不能误杀', () => {
  it('真实入库标题全部放行', () => {
    for (const title of REAL_TITLES) {
      assert.equal(matchesNoisePattern(title, '/art/2026/1205/123.html'), false, title);
    }
  });

  // 这是收紧成整串匹配的原因：之前用的是 /找回账号|…|扫码登录/，
  // 会把这条真实稿件连同标题一起丢掉。
  it('标题里出现「扫码登录」但讲的是别的，不能误杀', () => {
    const title = '警惕假冒银行「扫码登录」骗局：一条短信如何掏空企业账户';
    assert.equal(matchesNoisePattern(title, '/news/123.html'), false);
  });

  it('标题里出现「信息公开」但是一条真政策，不能误杀', () => {
    const title = '国家金融监督管理总局关于印发政府信息公开实施办法的通知';
    assert.equal(matchesNoisePattern(title, '/art/2026/1102/1.html'), false);
  });
});

describe('link-noise：跨域时政要闻', () => {
  const scSource = 'http://dfjrjgj.sc.gov.cn/';

  it('政府站首页转载的 gov.cn 时政要闻算噪声', () => {
    // 四川省地方金融管理局首页顶部挂的「国务院信息」块，
    // 通用提取器会把它当正文列表，一交就是 50 条。
    const href = 'https://www.gov.cn/yaowen/liebiao/202612/content_7087933.htm';
    assert.equal(matchesNoisePattern('《二十大以来重要文献选编》中册出版发行', href, scSource), true);
  });

  it('gov.cn 的 xinwen 频道同样拦掉', () => {
    const href = 'https://www.gov.cn/xinwen/2026-12/05/content_1.htm';
    assert.equal(matchesNoisePattern('某条时政新闻标题', href, scSource), true);
  });

  it('相对路径也会先解析成绝对地址再判，不能被绕过', () => {
    // 列表页里常见的相对链接；不解析的话 ^https?:// 开头匹配不上，规则就形同虚设。
    assert.equal(matchesNoisePattern('某条时政新闻标题', '/yaowen/2026/1.html', 'https://www.gov.cn/'), false);
    assert.equal(matchesNoisePattern('某条时政新闻标题', 'https://www.gov.cn/yaowen/2026/1.htm', 'https://www.gov.cn/'), false);
  });

  it('信源自己就在 gov.cn 上时不能拦（否则整站清空）', () => {
    const href = 'https://www.gov.cn/yaowen/liebiao/202612/content_7087933.htm';
    assert.equal(matchesNoisePattern('国务院印发关于做好金融五篇大文章的意见', href, 'https://www.gov.cn/'), false);
  });

  it('同域的政府站栏目链接不受影响', () => {
    const href = 'https://www.sc.gov.cn/10462/2026/12/5/abc.shtml';
    assert.equal(matchesNoisePattern('四川省出台供应链金融支持政策', href, scSource), false);
  });

  it('不传 sourceUrl 时保持旧行为（向后兼容）', () => {
    const href = 'https://www.gov.cn/yaowen/liebiao/202612/content_7087933.htm';
    assert.equal(matchesNoisePattern('某条时政新闻标题', href), false);
  });
});

describe('link-noise：阈值与可排查性', () => {
  it('长度阈值与抓取侧一致', () => {
    assert.equal(MIN_TITLE_LEN, 6);
    assert.equal(MAX_TITLE_LEN, 200);
  });

  it('命中时能说出是哪条规则', () => {
    const source = noisePatternSource('信息公开年报', '/x');
    assert.ok(source && source.includes('信息公开'));
    assert.equal(noisePatternSource('渤海银行获准接入上海票交所供应链票据平台', '/x'), null);
  });

  // 规则里有带 g 标志就会踩 lastIndex，这里保证反复调用结果稳定
  it('反复调用结果一致（无 lastIndex 泄漏）', () => {
    for (let i = 0; i < 3; i++) {
      assert.equal(matchesNoisePattern('信息公开年报', '/x'), true);
      assert.equal(matchesNoisePattern(REAL_TITLES[1], '/y'), false);
    }
  });
});
