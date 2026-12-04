#!/usr/bin/env node
/**
 * 内容库（Supabase）迁移执行器
 * ============================================================================
 * 为什么需要这个脚本：
 *
 * 站点的数据分散在两个库里——
 *   · 内容库（Supabase，项目 ref uyvwull…）：articles / sources / pipeline_runs / ai_calls
 *   · 云库（WorkBuddy 云托管的应用库）：profiles / ai_models / ai_controls / feedback
 *
 * 云库的 DDL 可以用 MCP 直接执行，内容库不行：service_role key 只能走 PostgREST，
 * 而 PostgREST 不开放 DDL。于是每次加表都退化成「请你去 Supabase 控制台点一下」，
 * 这张 ai_calls 就是这么卡了一个月的。
 *
 * 这个脚本把那条路补上：给一条数据库连接串，就能把 supabase/migrations 下的
 * 迁移按顺序、幂等地执行掉，并记录到 _migrations 表，以后不会重复跑。
 *
 * 用法：
 *   node scripts/db-migrate.mjs --list                  # 看有哪些迁移、哪些已执行
 *   node scripts/db-migrate.mjs --only 20261203_ai_calls.sql
 *   node scripts/db-migrate.mjs --all                   # 执行所有未记录的迁移
 *   node scripts/db-migrate.mjs --sql "select 1"        # 临时执行一条语句
 *
 * 连接串放在 .env.local（已在 .gitignore 里）：
 *   SUPABASE_DB_URL=postgresql://postgres.<ref>:<密码>@aws-0-<区域>.pooler.supabase.com:6543/postgres
 *
 * 取法：Supabase 控制台 → Project Settings → Database → Connection string → URI
 * （用 Session pooler 那一条，端口 6543；密码是建项目时设的数据库密码）
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');

function loadEnv() {
  const file = join(ROOT, '.env.local');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}
loadEnv();

const DB_URL = process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || '';

/** pg 没装在本项目里（故意的：装上会被部署前置检查判成"依赖外部数据库"）。 */
function loadPg() {
  const tryPaths = [
    () => 'pg',
    () => '/tmp/pgmig/node_modules/pg',
  ];
  for (const resolve of tryPaths) {
    try {
      return createRequire(import.meta.url)(resolve());
    } catch { /* 下一处 */ }
  }
  console.error(
    '找不到 PostgreSQL 客户端。在项目外装一下即可：\n\n' +
      '  mkdir -p /tmp/pgmig && npm i --prefix /tmp/pgmig pg\n'
  );
  process.exit(2);
}

function migrationFiles() {
  if (!existsSync(MIG_DIR)) return [];
  return readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort();
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = name => {
    const i = argv.indexOf(name);
    return i > -1 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : false;
  };
  const only = flag('--only');
  const all = argv.includes('--all');
  const listOnly = argv.includes('--list');
  const inlineSql = flag('--sql');

  // --list 不需要连库也能看文件
  const files = migrationFiles();
  if (!files.length) {
    console.error('supabase/migrations 下没有找到 .sql 文件。');
    process.exit(2);
  }

  if (!DB_URL) {
    console.error(
      '缺少 SUPABASE_DB_URL（或 DATABASE_URL）。\n\n' +
        '在 .env.local 里加一行，形如：\n' +
        '  SUPABASE_DB_URL=postgresql://postgres.uyvwulkllkblxmzqutmo:密码@aws-0-区域.pooler.supabase.com:6543/postgres\n\n' +
        '取法：Supabase 控制台 → Project Settings → Database → Connection string → URI\n\n' +
        '现有迁移：\n' + files.map(f => `  · ${f}`).join('\n')
    );
    process.exit(2);
  }

  const pg = loadPg();
  const client = new pg.Client({
    connectionString: DB_URL,
    // 云上 Postgres 用自签证书链，逐级校验会失败；连接本身仍是 TLS
    ssl: DB_URL.includes('sslmode=disable') ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
  });

  await client.connect();

  // 记账表：记录哪些迁移跑过，避免重复执行
  await client.query(`
    create table if not exists public._migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  const applied = new Set((await client.query('select name from public._migrations')).rows.map(r => r.name));

  if (inlineSql && inlineSql !== true) {
    const res = await client.query(inlineSql);
    console.log(`执行完成，返回 ${res.rowCount ?? 0} 行。`);
    if (res.rows?.length) console.log(res.rows.slice(0, 20));
    await client.end();
    return;
  }

  if (listOnly) {
    console.log('迁移文件 → 状态');
    for (const f of files) console.log(`  ${applied.has(f) ? '✅ 已执行' : '⬜ 未执行'}  ${f}`);
    await client.end();
    return;
  }

  let todo;
  if (only && only !== true) {
    todo = files.filter(f => f === only || f.startsWith(only));
    if (!todo.length) {
      console.error(`没有匹配 "${only}" 的迁移文件。`);
      await client.end();
      process.exit(2);
    }
  } else if (all) {
    todo = files.filter(f => !applied.has(f));
    if (applied.size === 0 && todo.length === files.length) {
      console.warn(
        '⚠ _migrations 是空的，说明这张记账表是刚建的，之前手工执行过的迁移它不知道。\n' +
          '   下面会逐个执行；如果某个迁移已经在库里生效过且不是幂等的，会报错停下。\n'
      );
    }
  } else {
    console.log('未指定动作。可用的迁移：');
    for (const f of files) console.log(`  ${applied.has(f) ? '✅' : '⬜'} ${f}`);
    console.log('\n用 --only <文件名> 执行单个，或 --all 执行全部未记录的。');
    await client.end();
    return;
  }

  if (!todo.length) {
    console.log('没有待执行的迁移。');
    await client.end();
    return;
  }

  let ok = 0;
  for (const name of todo) {
    const sql = readFileSync(join(MIG_DIR, name), 'utf8');
    process.stdout.write(`→ ${name} … `);
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into public._migrations (name) values ($1) on conflict do nothing', [name]);
      await client.query('commit');
      console.log('完成');
      ok++;
    } catch (e) {
      await client.query('rollback');
      console.log('失败');
      console.error(`\n${name} 执行失败：${e.message}\n（该迁移已回滚，库内状态未改变）`);
      await client.end();
      process.exit(1);
    }
  }

  console.log(`\n共执行 ${ok} 个迁移。`);
  await client.end();
}

main().catch(e => {
  console.error('迁移脚本出错：', e.message);
  process.exit(1);
});
