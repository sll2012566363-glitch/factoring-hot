import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as cheerio from 'cheerio';
import { extractContentHtml } from '../src/lib/extract-content';

describe('extractContentHtml 工具条过滤', () => {
  it('剥掉天津政府站无障碍/简繁工具条（含 zzms logo 图）', () => {
    const html = `
      <div class="TRS_Editor">
        <p>
          <a id="simplifiedLink">简体</a><span class="jgline">|</span>
          <a id="translateLink">繁体</a>
          <a id="toolbarSwitch">无障碍</a>
          <a id="zzmsbtn"><img class="wza-img" src="/images/zzmslogo.png"><span>长者模式</span></a>
        </p>
        <p style="text-indent:43px">为切实做好商业保理公司监管评级工作，进一步加强商业保理行业监管，规范商业保理公司经营行为，防范化解金融风险，促进商业保理行业规范健康发展，现将有关事项通知如下。</p>
        <p>各商业保理公司应当于本年度内按照监管评级要求完成评级申报，如实填报各项数据，并对报送材料的真实性、准确性、完整性负责。</p>
      </div>`;
    const $ = cheerio.load(html);
    const result = extractContentHtml($, 'https://jrgz.tj.gov.cn/zwgk/xxx.html');
    assert.ok(!result.html.includes('简体'));
    assert.ok(!result.html.includes('繁体'));
    assert.ok(!result.html.includes('无障碍'));
    assert.ok(!result.html.includes('长者模式'));
    assert.ok(!result.html.includes('zzmslogo'));
    assert.ok(!result.html.includes('zzmsbtn'));
    assert.ok(result.html.includes('商业保理公司监管评级'));
  });

  it('正文若讨论"无障碍"政策，长段落不被误删', () => {
    const html = `
      <div class="TRS_Editor">
        <p style="text-indent:43px">为加强无障碍环境建设，保障残疾人、老年人平等、充分、便捷地参与社会生活，促进社会全体成员共享经济社会发展成果，特制定本办法。</p>
        <p>本办法所称无障碍环境建设，是指为残疾人、老年人等社会成员自主安全地通行道路、出入建筑物等提供便利的工程建设。</p>
      </div>`;
    const $ = cheerio.load(html);
    const result = extractContentHtml($, 'https://example.gov.cn/x.html');
    assert.ok(result.html.includes('无障碍环境建设'));
  });

  it('未污染正文时结果不变（幂等/无副作用）', () => {
    const html = `<div class="TRS_Editor"><p>这是正文第一段，内容完整详实，用于验证未受污染的正文在提取后保持不变，段落足够长以通过质量闸门，不会因为工具条过滤逻辑而产生误删副作用。</p><p>这是第二段，同样具备充足的文字量，确保提取结果符合预期并且完整保留原始正文内容。</p></div>`;
    const $ = cheerio.load(html);
    const result = extractContentHtml($, 'https://example.gov.cn/x.html');
    assert.ok(result.html.includes('正文第一段'));
  });
});
