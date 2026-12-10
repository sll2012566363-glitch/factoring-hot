#!/usr/bin/env node
/**
 * 数据层自检：找「页面上会露馅」的数据问题。
 *
 * 关注点不是数据完整性本身，而是它会不会变成用户看到的东西——
 * 比如入选文章正文为空，详情页就是一片空白；pub_date 在未来，
 * 相对时间会显示成「52 分钟后」。
 */

import { createClient } from '@supabase/supabase-js';

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const issues = [];
function add(level, title, detail, samples = []) {
  issues.push({ level, title, detail, samples });
}

async function main() {
  // 总量与状态分布
  const { count: total } = await sb.from('articles').select('*', { count: 'exact', head: true });
  console.log('文章总数:', total);

  const { data: statusRows } = await sb.from('articles').select('status,is_selected').limit(10000);
  const dist = {};
  for (const r of statusRows ?? []) dist[`${r.status}/${r.is_selected}`] = (dist[`${r.status}/${r.is_selected}`] ?? 0) + 1;
  console.log('status/is_selected 分布:', JSON.stringify(dist));

  // —— 1. 入选但正文为空：详情页会空白 ——
  const { data: emptyContent } = await sb.from('articles')
    .select('id,title,content,content_word_count')
    .eq('status', 'selected').eq('is_selected', true).eq('content_quality', 'full')
    .or('content.is.null,content.eq.')
    .limit(20);
  if (emptyContent?.length) {
    add('P0', '入选文章正文为空', `${emptyContent.length} 篇入选文章 content 为空，详情页会显示空白正文`, emptyContent.map(a => `${a.id} ${(a.title || '').slice(0, 30)}`));
  }

  // —— 2. 入选但正文过短：可能是抓取残缺 ——
  const { data: shortContent } = await sb.from('articles')
    .select('id,title,content_word_count')
    .eq('status', 'selected').eq('is_selected', true).eq('content_quality', 'full')
    .lt('content_word_count', 50)
    .limit(20);
  if (shortContent?.length) {
    add('P1', '入选文章正文过短', `${shortContent.length} 篇字数 < 50，可能是抓取残缺`, shortContent.map(a => `${a.id} ${a.content_word_count}字 ${(a.title || '').slice(0, 26)}`));
  }

  // —— 3. 标题重复：同一事件多条重复上站 ——
  const { data: allTitles } = await sb.from('articles')
    .select('title,id').eq('status', 'selected').eq('is_selected', true).limit(5000);
  const titleMap = new Map();
  for (const a of allTitles ?? []) {
    const key = (a.title || '').trim();
    if (!key) continue;
    titleMap.set(key, (titleMap.get(key) ?? []).concat(a.id));
  }
  const dups = [...titleMap.entries()].filter(([, ids]) => ids.length > 1);
  if (dups.length) {
    add('P1', '入选文章标题重复', `${dups.length} 组标题重复（同题多篇同时上站）`, dups.slice(0, 8).map(([t, ids]) => `${ids.length}份：${t.slice(0, 34)}`));
  }

  // —— 4. pub_date 异常：未来时间会显示成「N 分钟后」 ——
  const now = new Date();
  const future = new Date(now.getTime() + 24 * 3600 * 1000).toISOString();
  const { data: futureRows } = await sb.from('articles')
    .select('id,title,pub_date').eq('status', 'selected').gt('pub_date', future).limit(20);
  if (futureRows?.length) {
    add('P2', '发布日期在未来', `${futureRows.length} 篇 pub_date 超过当前时间 24 小时，页面相对时间会显示「N 分钟后」`, futureRows.map(a => `${a.pub_date?.slice(0, 10)} ${(a.title || '').slice(0, 26)}`));
  }

  // —— 5. 信源为空：卡片上来源是空白 ——
  const { data: noSource } = await sb.from('articles')
    .select('id,title,source_name').eq('status', 'selected').or('source_name.is.null,source_name.eq.').limit(20);
  if (noSource?.length) {
    add('P2', '来源名称为空', `${noSource.length} 篇入选文章没有 source_name`, noSource.map(a => `${a.id} ${(a.title || '').slice(0, 30)}`));
  }

  // —— 6. 链接不可达字段：link 为空 ——
  const { data: noLink } = await sb.from('articles')
    .select('id,title').eq('status', 'selected').or('link.is.null,link.eq.').limit(20);
  if (noLink?.length) {
    add('P1', '原文链接为空', `${noLink.length} 篇入选文章 link 为空，「查看原文」会跳空`, noLink.map(a => `${a.id} ${(a.title || '').slice(0, 30)}`));
  }

  // —— 7. 报告数据是否缺失（首页/报告页会空） ——
  for (const [table, label] of [['daily_reports', '日报'], ['weekly_reports', '周报'], ['monthly_reports', '月刊']]) {
    const { count } = await sb.from(table).select('*', { count: 'exact', head: true });
    if (!count) add('P0', `${label}表为空`, `${label}没有任何记录，对应页面会是空的`);
    else console.log(`${label}记录数:`, count);
  }

  // —— 8. 事件（议题）数据 ——
  const { data: events } = await sb.from('events').select('id,title,article_count').order('article_count', { ascending: false }).limit(5);
  console.log('事件样例:', (events ?? []).map(e => `${e.article_count}篇 ${(e.title || '').slice(0, 20)}`).join(' | '));

  // —— 9. 信源健康 ——
  const { data: sources } = await sb.from('sources').select('active,last_fetch_status,consecutive_failures');
  const activeSources = (sources ?? []).filter(s => s.active);
  const errActive = activeSources.filter(s => s.last_fetch_status && s.last_fetch_status !== 'success');
  console.log(`信源: 在用 ${activeSources.length} / 总 ${sources?.length}`);
  if (errActive.length) {
    add('P1', '在用信源状态异常', `${errActive.length} 个在用信源 last_fetch_status 非 success`);
  }

  // —— 输出 ——
  console.log('\n================ 数据层汇总 ================');
  if (!issues.length) {
    console.log('未发现数据问题');
  } else {
    for (const i of issues) {
      console.log(`\n[${i.level}] ${i.title}`);
      console.log(`  ${i.detail}`);
      for (const s of i.samples.slice(0, 6)) console.log(`    · ${s}`);
    }
  }
}

main().catch(e => { console.error('自检脚本自身出错:', e); process.exit(2); });
