import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOREIGN_SOURCE_IDS,
  ORIGINAL_TITLE_CLASS,
  buildBilingualHtml,
  buildBilingualText,
  isForeignSource,
  needsTranslation,
  splitOriginalTitle,
  splitParagraphs,
  wrapOriginalTitle,
} from '../src/lib/i18n';

describe('needsTranslation', () => {
  it('纯英文标题要翻', () => {
    assert.equal(needsTranslation('IFC inks US$7bn credit insurance deal'), true);
  });

  it('纯中文标题不翻', () => {
    assert.equal(needsTranslation('国务院办公厅关于加强中小企业回款难问题治理的通知'), false);
  });

  it('中文标题里夹英文缩写不翻', () => {
    // 关键：判据是中文占比，不是「有没有英文字母」
    assert.equal(needsTranslation('中信银行落地首单 QFII 托管业务'), false);
  });

  it('日文标题要翻（有汉字但混假名）', () => {
    assert.equal(needsTranslation('ファクタリング市場の動向について'), true);
  });

  it('太短的不判', () => {
    assert.equal(needsTranslation('FCI'), false);
    assert.equal(needsTranslation(''), false);
    assert.equal(needsTranslation(null), false);
  });

  it('纯数字符号不判', () => {
    assert.equal(needsTranslation('2026 - 12 - 05'), false);
  });
});

describe('isForeignSource', () => {
  it('四个国际源都在清单里', () => {
    for (const id of ['fci-intl', 'gtr-intl', 'txf-intl', 'icc-intl']) {
      assert.equal(isForeignSource(id), true, id);
      assert.equal(FOREIGN_SOURCE_IDS.has(id), true, id);
    }
  });

  it('国内源不算外文源', () => {
    assert.equal(isForeignSource('pbc'), false);
    assert.equal(isForeignSource(null), false);
    assert.equal(isForeignSource(undefined), false);
  });
});

describe('splitParagraphs', () => {
  it('只取长度够的 p，丢掉日期署名这类碎片', () => {
    const html = '<p>short</p><p>This is a long enough paragraph for translation.</p>';
    assert.deepEqual(splitParagraphs(html), ['This is a long enough paragraph for translation.']);
  });

  it('剥掉段落内的行内标签，保留文字', () => {
    const html = '<p>FCI published <a href="#">its annual report</a> covering 2025 volumes.</p>';
    assert.deepEqual(splitParagraphs(html), ['FCI published its annual report covering 2025 volumes.']);
  });

  it('没有 p 标签时按空行切，不整篇丢', () => {
    const html = 'First block of text that is long enough.<br/><br/>Second block of text that is also long enough.';
    const out = splitParagraphs(html);
    assert.equal(out.length, 2);
    assert.match(out[0], /First block/);
  });

  it('空输入返回空数组', () => {
    assert.deepEqual(splitParagraphs(null), []);
    assert.deepEqual(splitParagraphs(''), []);
  });
});

describe('buildBilingualHtml', () => {
  const original = '<p>Trade finance volumes rose sharply in the first half of 2026.</p>'
    + '<p>Regulators in the region published new factoring rules last month.</p>';
  const translated = [
    '2026 年上半年贸易融资规模大幅上升。',
    '该地区监管机构上月发布了新的保理规则。',
  ];

  it('一段原文紧跟一段译文，交替排列', () => {
    const html = buildBilingualHtml(original, translated);
    const order = [...html.matchAll(/class="(i18n-pair-original|i18n-pair-translation)"/g)].map((m) => m[1]);
    assert.deepEqual(order, [
      'i18n-pair-original', 'i18n-pair-translation',
      'i18n-pair-original', 'i18n-pair-translation',
    ]);
  });

  it('原文段落保留行内标签', () => {
    const html = buildBilingualHtml(
      '<p>FCI said <strong>volumes grew</strong> across all regions in 2026.</p>',
      ['FCI 表示 2026 年各区域规模均有增长。'],
    );
    assert.match(html, /<strong>volumes grew<\/strong>/);
  });

  it('译文里的尖括号被转义，不能引入标签', () => {
    const html = buildBilingualHtml(original, ['<script>alert(1)</script> 这一年规模上升。']);
    assert.equal(html.includes('<script>'), false);
    assert.match(html, /&lt;script&gt;/);
  });

  it('译文少于原文时，多出的段落只显示原文', () => {
    const html = buildBilingualHtml(original, ['只有第一段有译文。']);
    assert.equal((html.match(/i18n-pair-original/g) || []).length, 2);
    assert.equal((html.match(/i18n-pair-translation/g) || []).length, 1);
  });

  it('译文为空串时不留空段落', () => {
    const html = buildBilingualHtml(original, ['', '   ']);
    assert.equal((html.match(/i18n-pair-translation/g) || []).length, 0);
  });
});

describe('原文标题副行', () => {
  it('wrapOriginalTitle 带 class 与 lang', () => {
    const block = wrapOriginalTitle('IFC inks US$7bn deal');
    assert.match(block, new RegExp(`class="${ORIGINAL_TITLE_CLASS}"`));
    assert.match(block, /lang="en"/);
  });

  it('splitOriginalTitle 取出原文标题并把它从正文里去掉', () => {
    const html = `${wrapOriginalTitle('IFC inks US$7bn deal')}\n<p class="i18n-pair-original">Body.</p>`;
    const { originalTitle, body } = splitOriginalTitle(html);
    assert.equal(originalTitle, 'IFC inks US$7bn deal');
    assert.equal(body.includes(ORIGINAL_TITLE_CLASS), false);
    assert.match(body, /i18n-pair-original/);
  });

  it('没有标记块时原样返回正文', () => {
    const { originalTitle, body } = splitOriginalTitle('<p>纯中文正文。</p>');
    assert.equal(originalTitle, null);
    assert.equal(body, '<p>纯中文正文。</p>');
  });

  it('标题里的 & < > 被转义后仍能取回', () => {
    const block = wrapOriginalTitle('A & B <trade> deal');
    const { originalTitle } = splitOriginalTitle(block);
    assert.equal(originalTitle, 'A & B <trade> deal');
  });
});

describe('buildBilingualText', () => {
  it('原文与译文交替拼成检索文本', () => {
    const text = buildBilingualText(['English one.', 'English two.'], ['中文一。', '中文二。']);
    assert.equal(text, 'English one.\n\n中文一。\n\nEnglish two.\n\n中文二。');
  });

  it('译本缺失时仍保留原文，检索不会漏', () => {
    const text = buildBilingualText(['English one.', 'English two.'], ['中文一。']);
    assert.match(text, /English two\./);
  });
});
