import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FACTORING_SOURCE_WHITELIST,
  editorialExclusionReason,
  isRelevant,
  keywordScore,
  matchesCandidateTopic,
  matchesTopicSignal,
} from '../src/lib/relevance';
import { FOREIGN_SOURCE_IDS } from '../src/lib/i18n';

describe('英文标题的主题识别', () => {
  it('核心短语命中核心主题', () => {
    for (const title of [
      'Preparing Factoring Operations for an AI-Powered Future',
      'From Supply Chain Finance to Factoring: A Gateway to Underserved Markets',
      'Reverse factoring gains ground in Asia',
      'Receivables finance volumes hit a record',
    ]) {
      assert.equal(matchesTopicSignal(title), true, title);
    }
  });

  it('机构缩写单独也算核心信号', () => {
    assert.equal(matchesTopicSignal('FCI publishes its annual review'), true);
    assert.equal(matchesTopicSignal('ITFA and BAFT issue joint guidance'), true);
  });

  it('组合词（行业词 + 融资动作）进候选池', () => {
    assert.equal(matchesCandidateTopic('EBRD backs Jordanian bank with US$50mn trade finance facility'), true);
    assert.equal(matchesCandidateTopic('New rules on invoice discounting for SME suppliers'), true);
  });

  it('词边界必须生效：不能把普通单词误当机构缩写', () => {
    // 裸 includes('fci') 会命中 "specific"，includes('ifc') 会命中 "difficult"
    assert.equal(matchesTopicSignal('A specific rule for difficult cases'), false);
    assert.equal(keywordScore('A specific rule for difficult cases'), 0);
  });

  it('与供应链金融无关的英文标题不命中', () => {
    assert.equal(matchesTopicSignal('Iranian bank in London set to enter administration'), false);
  });

  it('英文核心词在关键词打分里与中文强词同权（+2）', () => {
    assert.ok(keywordScore('New factoring rules published') >= 2);
  });
});

describe('外文源白名单', () => {
  it('四个国际源都在白名单里，与 FOREIGN_SOURCE_IDS 一一对应', () => {
    for (const id of FOREIGN_SOURCE_IDS) {
      assert.equal(FACTORING_SOURCE_WHITELIST.has(id), true, `${id} 应在白名单`);
    }
  });

  it('英文标题不会被当成站点噪音或畸形标题', async () => {
    for (const title of [
      'IFC inks US$7bn credit insurance deal',
      'Reimagining trade, risk distribution and defence at ITFA Split',
    ]) {
      assert.equal(editorialExclusionReason(title, ''), null, title);
    }
  });

  it('外文源命中核心词 → 直接判相关', async () => {
    const rel = await isRelevant('New factoring rules published in the EU', '', { sourceId: 'fci-intl' });
    assert.equal(rel.relevant, true);
    assert.equal(rel.method, 'keyword');
  });

  it('外文源不命中核心词 → 无 reason 的 skipped，抓取脚本据此保留为候选', async () => {
    const rel = await isRelevant('From Credit Cover to Allocation of Loss', '', { sourceId: 'fci-intl' });
    assert.equal(rel.relevant, false);
    assert.equal(rel.method, 'skipped');
    assert.equal(rel.reason, undefined);
  });

  it('非白名单源不命中核心词 → 带 reason，直接丢弃', async () => {
    const rel = await isRelevant('From Credit Cover to Allocation of Loss', '', { sourceId: 'some-media' });
    assert.equal(rel.relevant, false);
    assert.equal(rel.reason, 'missing_core_topic_keyword');
  });

  it('培训广告无论来自哪个源都拦', async () => {
    const rel = await isRelevant('保理实操培训班开始报名', '', { sourceId: 'fci-intl' });
    assert.equal(rel.relevant, false);
    assert.equal(rel.reason, 'training_ad');
  });
});
