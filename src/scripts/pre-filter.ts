/**
 * 预筛层：用关键词 + 便宜模型批量判断文章是否与保理/供应链金融相关
 * 无关文章直接标记 pre_filtered=false，后续 enrich/score 跳过
 *
 * 设计原则（对齐 AIHOT）：能用代码处理的，一律不用模型
 */
import { createClient } from '@supabase/supabase-js';
import { keepProcessAlive } from '../lib/keep-process-alive';
import {
  editorialExclusionReason,
  FACTORING_SOURCE_WHITELIST,
  matchesCandidateTopic,
  matchesTopicSignal,
} from '../lib/relevance';
import { isScriptInvoked } from '../lib/script-entry';
import { fallbackDecision, readBatchDecisions } from '../lib/pre-filter-decisions';
import { readUsage, recordAiCall } from '../lib/ai-accounting';
import { checkAiBudget } from '../lib/ai-budget';
import { isPurposeEnabled } from '../lib/ai-controls';
import { resolveAiControls } from '../lib/ai-controls-env';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const LLM_API_URL = process.env.LLM_API_URL || 'https://api.deepseek.com/v1';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_MODEL = process.env.LLM_MODEL || 'deepseek-chat';

interface Article {
  id: string;
  title: string;
  link: string;
  content: string | null;
  excerpt: string | null;
  source_id: string;
}

/**
 * 关键词快速过滤
 * @returns true=通过, false=淘汰, null=不确定需LLM
 */
function keywordFilter(title: string, text: string, sourceId?: string, link?: string): boolean | null {
  if (editorialExclusionReason(title, link)) return false;

  const combined = `${title} ${text}`;

  // 行业垂直信源先交模型复核；协会内部事务及培训广告已在上方拦截。
  if (sourceId && FACTORING_SOURCE_WHITELIST.has(sourceId)) return null;

  // 一般信源命中扩展业务组合后交 LLM 复核；只有直接核心词才快速通过。
  if (!matchesCandidateTopic(combined)) return false;
  if (matchesTopicSignal(combined)) return true;
  return null;
}

/** step-3.7-flash 偶发在 JSON 外包裹 Markdown 或前置文本，先归一化再解析。 */
function parseBatchPayload(raw: string): unknown {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const candidates: string[] = [cleaned];
  const objectStart = cleaned.indexOf('{');
  const objectEnd = cleaned.lastIndexOf('}');
  if (objectStart >= 0 && objectEnd > objectStart) candidates.push(cleaned.slice(objectStart, objectEnd + 1));
  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* try the next form */ }
  }
  return null;
}

/**
 * 批量LLM过滤：一次发10篇标题+短摘要，让模型判断是否跟保理/供应链金融相关。
 * 批次间并发3——串行时950篇积压要20+分钟，管道10分钟超时跑不完一轮。
 */
async function batchFilterWithLLM(articles: Article[]): Promise<Map<string, boolean>> {
  const results = new Map<string, boolean>();

  if (!LLM_API_KEY) {
    console.log('  ⚠ LLM_API_KEY not set; using deterministic core-topic fallback');
    fallbackOnLLMFailure(articles, results);
    return results;
  }

  // 后台开关：明确关掉就不要再发请求。规则兜底是本地算的，不花钱。
  const controls = await resolveAiControls();
  if (controls.note) console.log(`  ⚠ ${controls.note}`);
  if (!isPurposeEnabled(controls, 'pre_filter')) {
    console.log('  ⏸ 后台已关闭「预筛调用」：本轮按规则判定，不消耗模型额度');
    fallbackOnLLMFailure(articles, results);
    return results;
  }

  // 预算闸：今日 token 已超上限就不再发请求。预筛只是「筛掉明显无关的」，
  // 规则兜底够用——比让整条链路在超预算后停摆一周要好。
  const budget = await checkAiBudget(supabase, 'pre_filter');
  if (budget.note) console.log(`  ⚠ ${budget.note}`);
  if (budget.exceeded) {
    console.log(`  ⏸ 今日模型用量已超预算（上限 ${budget.limit.toLocaleString()} tokens）：本轮按规则判定`);
    fallbackOnLLMFailure(articles, results);
    return results;
  }

  const batchSize = 10;
  const batches: Article[][] = [];
  for (let i = 0; i < articles.length; i += batchSize) {
    batches.push(articles.slice(i, i + batchSize));
  }

  let nextBatch = 0;
  const worker = async () => {
    while (nextBatch < batches.length) {
      const batch = batches[nextBatch++];
      await filterOneBatch(batch, results);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return results;
}

async function filterOneBatch(batch: Article[], results: Map<string, boolean>) {
  // 标题常被站点截断或歧义，附60字摘要给模型判断依据
  const articleList = batch.map((a, idx) => {
      const brief = (a.excerpt || a.content || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
      return `${idx + 1}. [${a.source_id}] ${a.title}${brief ? `\n   摘要：${brief}` : ''}`;
    }).join('\n');

    const prompt = `你是供应链金融领域的内容审核专家。判断以下文章标题是否属于供应链金融（含商业保理、应收账款融资）的实质资讯，或直接影响该行业的内容。

【判为相关】满足之一即放行（交下游评分细化，不必严苛）：
- 直接相关：保理业务、应收账款融资/转让、供应链金融、商业保理、银行保理、融资租赁、债权转让、供应链ABS/ABN、动产融资统一登记(中登)、反向保理、保兑仓、票据/供应链票据贴现
- 间接但影响行业：账期/回款/应收账款或应付账款治理、拖欠中小企业账款治理、中小企业融资难贵、贸易金融、核心企业确权、信用流转、产融结合、普惠金融信贷
- 监管与政策：央行/金监总局/证监会/地方金融监管局发布涉及信贷、货币、普惠、供应链金融、融资租赁、建设审批、商业保理监管的动态或制度，即便标题未直接写"保理"
- 租赁行业动态：融资租赁/金融租赁业务规模、监管、项目、案例、行业报告
- 真实行业事件、案例、数据、企业动态、行业报告

【判为不相关】满足之一：
- 培训课/研修班/总裁班/招商会/峰会报名等课程或活动招生广告
- 白皮书/资料包/扫码领取/加微信/进群等引流留资(lead-gen)
- 正文无实质内容：空壳、纯导航、纯机构介绍、党建/组织内部活动
- 仅蹭"供应链""保理"等词但实际讲个股行情/IPO/纯宏观叙事/与金融供应链无关的其他行业

注意：不要因标题未出现"保理"二字就误判为无关；只要主题落在上述"间接但影响行业"或"监管政策"范围内即判相关，请放在详细打分阶段细分。只有明显无关或营销/空壳内容才判不相关。

文章列表：
${articleList}

返回JSON对象（注意：items 必须是数组）：
{"items": [{"index": 1, "relevant": true}, {"index": 2, "relevant": false}]}
只返回JSON，不要其他内容。`;

  const callStartedAt = Date.now();
  try {
      const response = await fetch(`${LLM_API_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${LLM_API_KEY}`,
        },
        body: JSON.stringify({
          model: LLM_MODEL,
          messages: [{ role: 'user', content: prompt }],
          response_format: { type: 'json_object' },
          temperature: 0.1,
          // flash 模型会先输出长推理链；300 会把 JSON 截断在推理段里，
          // 导致整批解析失败退回纯关键词兜底。
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(60000),
      });

      if (!response.ok) {
        const errBody = (await response.text()).replace(/\s+/g, ' ');
        console.log(`  LLM API error ${response.status}, 保守处理本批：仅高置信关键词命中保留`);
        await recordAiCall(supabase, {
          purpose: 'pre_filter',
          model: LLM_MODEL,
          ok: false,
          statusCode: response.status,
          latencyMs: Date.now() - callStartedAt,
          batchSize: batch.length,
          error: `HTTP ${response.status} ${errBody}`,
        });
        fallbackOnLLMFailure(batch, results);
        return;
      }

      const data = await response.json() as {
        choices: Array<{ message: { content: string } }>;
      };
      const usage = readUsage(data);
      await recordAiCall(supabase, {
        purpose: 'pre_filter',
        model: LLM_MODEL,
        ok: true,
        statusCode: response.status,
        latencyMs: Date.now() - callStartedAt,
        batchSize: batch.length,
        promptTokens: usage.promptTokens ?? undefined,
        completionTokens: usage.completionTokens ?? undefined,
        totalTokens: usage.totalTokens ?? undefined,
      });
      const raw = data.choices?.[0]?.message?.content || '{}';
      const parsed = parseBatchPayload(raw);
      if (!parsed) {
        console.log(`  Invalid JSON response: ${raw.slice(0, 80).replace(/\s+/g, ' ')}，保守处理本批`);
        fallbackOnLLMFailure(batch, results);
        return;
      }

      // 解析结果 — 支持 {items: [...]} 或直接 [...]
      for (const [id, decision] of readBatchDecisions(parsed, batch.map(a => a.id))) {
        results.set(id, decision);
      }

      // 模型漏项时按确定性规则兜底，不能默认为通过。
      fallbackOnLLMFailure(batch, results);
  } catch (error) {
    const msg = (error as Error).message;
    console.log(`  LLM batch error: ${msg.substring(0, 60)}, 保守处理本批：仅高置信关键词命中保留`);
    await recordAiCall(supabase, {
      purpose: 'pre_filter',
      model: LLM_MODEL,
      ok: false,
      latencyMs: Date.now() - callStartedAt,
      batchSize: batch.length,
      error: msg,
    });
    fallbackOnLLMFailure(batch, results);
  }
}

/**
 * LLM 不可用时的保守兜底：不盲目保留，只让命中高置信关键词的文章过关，
 * 不确定项保持 pre_filtered=null，下一轮重新审核，不因服务故障淘汰文章。
 */
function fallbackOnLLMFailure(batch: Article[], results: Map<string, boolean>) {
  for (const a of batch) {
    if (!results.has(a.id)) {
      const decision = fallbackDecision(a);
      if (decision !== null) results.set(a.id, decision);
    }
  }
}

export async function runPreFilter() {
  console.log('🔍 Starting pre-filter...\n');

  // 查找最近60天未预筛的文章，支持分页补抓的历史文章进入统一审核。
  const sixtyDaysAgo = new Date();
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);

  const { data: articles, error } = await supabase
    .from('articles')
    .select('id, title, link, content, excerpt, source_id')
    .is('pre_filtered', null)
    .gte('pub_date', sixtyDaysAgo.toISOString())
    .order('pub_date', { ascending: false })
    .limit(1500);

  if (error) {
    console.error('Failed to fetch articles:', error);
    throw error;
  }

  if (!articles || articles.length === 0) {
    console.log('No articles to pre-filter.');
    return { passed: 0, filtered: 0, deferred: 0, total: 0 };
  }

  console.log(`Found ${articles.length} articles to pre-filter\n`);

  // Phase 1: 关键词快筛
  const passed: string[] = [];
  const filtered: string[] = [];
  const needsLLM: Article[] = [];

  for (const article of articles) {
    const text = `${article.content || ''} ${article.excerpt || ''}`;
    const result = keywordFilter(article.title, text, article.source_id, article.link);

    if (result === true) {
      passed.push(article.id);
    } else if (result === false) {
      filtered.push(article.id);
    } else {
      needsLLM.push(article);
    }
  }

  console.log(`Phase 1 (关键词): ${passed.length} 通过, ${filtered.length} 淘汰, ${needsLLM.length} 待LLM\n`);

  // Phase 2: LLM批量判断
  let llmPassed = 0;
  let llmFiltered = 0;

  if (needsLLM.length > 0) {
    console.log(`Phase 2: LLM批量过滤 ${needsLLM.length} 篇...`);
    const llmResults = await batchFilterWithLLM(needsLLM);

    for (const [id, relevant] of llmResults) {
      if (relevant) {
        passed.push(id);
        llmPassed++;
      } else {
        filtered.push(id);
        llmFiltered++;
      }
    }

    console.log(`Phase 2 (LLM): ${llmPassed} 通过, ${llmFiltered} 淘汰\n`);
  }

  // Phase 3: 批量更新数据库
  const batchSize = 100;

  if (passed.length > 0) {
    for (let i = 0; i < passed.length; i += batchSize) {
      const batch = passed.slice(i, i + batchSize);
      const { error } = await supabase
        .from('articles')
        .update({ pre_filtered: true, status: 'pending', is_selected: false, score: null })
        .in('id', batch);
      if (error) throw new Error(`Failed to update passed batch: ${error.message}`);
    }
  }

  if (filtered.length > 0) {
    for (let i = 0; i < filtered.length; i += batchSize) {
      const batch = filtered.slice(i, i + batchSize);
      const { error } = await supabase
        .from('articles')
        .update({
          pre_filtered: false,
          // 淘汰即归档：reconcile-selection 只处理有 LLM 分数的文章，
          // 若这里只翻 pre_filtered 标志，淘汰项会永久停在 pending。
          status: 'rejected',
          is_selected: false,
          ai_reason: '预筛淘汰：标题与摘要均无保理/供应链金融相关信号',
        })
        .in('id', batch);
      if (error) throw new Error(`Failed to update filtered batch: ${error.message}`);
    }
  }

  const deferred = articles.length - passed.length - filtered.length;
  if (deferred) console.warn(`⚠ ${deferred} 篇因模型不可用或响应缺项保留待审，下一轮重试`);
  console.log(`\n✅ Pre-filter complete!`);
  console.log(`   通过: ${passed.length} (${(passed.length / articles.length * 100).toFixed(1)}%)`);
  console.log(`   淘汰: ${filtered.length} (${(filtered.length / articles.length * 100).toFixed(1)}%)`);
  console.log(`   总计: ${articles.length}`);

  return {
    passed: passed.length,
    filtered: filtered.length,
    deferred,
    total: articles.length,
  };
}

const isMain = isScriptInvoked(/pre-filter/);
if (isMain) {
  keepProcessAlive(runPreFilter()).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
