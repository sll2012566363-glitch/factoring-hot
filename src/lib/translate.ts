/**
 * 外文资讯的翻译层。
 *
 * 只做两件事：把标题译成中文（原文留作副行）、把正文段落逐段译成中文（与原文交替排版）。
 *
 * 两条设计原则：
 *
 * 1. **绝不因为翻译失败而丢文章**。所有函数失败时返回原文/null，由调用方决定降级为
 *    「保留英文原文、不做双语」。翻译是增强项，不是入库的前置条件——一次 LLM 超时
 *    不该让一篇 FCI 的深度稿消失。
 *
 * 2. **不许模型合并、概括、解释**。金融文本里段落顺序和限定语都有意义，
 *    所以用「等长 JSON 数组」交换数据，条数对不上就整批弃用，
 *    而不是硬拼——错位的译文比没有译文危险得多。
 */

const DEFAULT_TIMEOUT_MS = 30_000;
/** 一次送给模型的最大段落数。太多会被截断，太少则调用次数爆炸。 */
const PARAGRAPHS_PER_CALL = 6;
/**
 * 单篇最多翻多少段 / 多少字符。
 *
 * 原先只限 18 段，实测 FCI 的稿件动辄 30 段——翻到 18 段就停，后半篇只剩英文，
 * 「一段原文一段翻译」的对照关系在视觉上断掉，读者会以为漏翻。
 * 改成段数与字符数双限：常见稿件（≤30 段、≤9000 字符）能整篇翻完，
 * 真正的长报告仍设上限，避免一次 enrich 卡在单个 LLM 调用上。
 */
const MAX_TRANSLATED_PARAGRAPHS = 30;
const MAX_TRANSLATED_CHARS = 9000;

interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

function readConfig(): LlmConfig | null {
  const apiKey = process.env.LLM_API_KEY || process.env.DEEPSEEK_API_KEY;
  if (!apiKey) return null;
  const baseUrl =
    process.env.LLM_API_URL || process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1';
  const model = process.env.LLM_MODEL || 'deepseek-chat';
  return { apiKey, baseUrl, model };
}

async function chat(config: LlmConfig, prompt: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<string> {
  const resp = await fetch(`${config.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0.1,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}`);
  const data = await resp.json();
  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) throw new Error('LLM 返回空内容');
  return text.trim();
}

/**
 * 译标题。
 *
 * 要求模型只输出译文本身——标题要直接进 `<h1>`，带引号、带「译文：」前缀都会污染版式。
 * 失败返回 null，调用方保留英文原标题。
 */
export async function translateTitle(title: string): Promise<string | null> {
  const config = readConfig();
  if (!config) return null;
  const prompt = `把下面的供应链金融/保理行业新闻标题译成简体中文。

要求：
- 只输出译文，不要引号、不要「译文：」之类的前缀、不要解释
- 保留专有名词与机构缩写（FCI、IFC、BAFT、TXF 等不译）
- 术语按中国供应链金融行业习惯：factoring=保理，reverse factoring=反向保理，receivables finance=应收账款融资，supply chain finance=供应链金融，forfaiting=福费廷，working capital=营运资金
- 不超过 60 字，不要为了凑字数而增删信息

标题：${title}`;
  try {
    const out = await chat(config, prompt, 20_000);
    const cleaned = cleanTranslatedTitle(out);
    return cleaned && cleaned.length >= 4 ? cleaned : null;
  } catch (error) {
    console.warn(`  ⚠ 标题翻译失败，保留原文：${(error as Error).message}`);
    return null;
  }
}

/**
 * 清洗模型给的标题译文。
 *
 * 模型很爱把整句包起来：`“反向保理加速普及”`、`《全球保理年鉴》`、`译文：xxx`。
 * 这些都会原样进 `<h1>`，引号和前缀必须剥掉。
 * 注意中文弯引号（“”‘’）与书名号（《》）不在 ASCII 引号里，只写 `["']` 会漏。
 */
function cleanTranslatedTitle(raw: string): string {
  const LEADING_QUOTES = /^["'“”‘’「『《]+/;
  const TRAILING_QUOTES = /["'“”‘’」』》]+$/;
  return raw
    .split('\n')[0]
    .trim()
    .replace(/^(译文|翻译|中文标题)[:：]\s*/, '')
    .trim()
    .replace(LEADING_QUOTES, '')
    .replace(TRAILING_QUOTES, '')
    .trim();
}

/**
 * 逐段译正文，返回与输入等长（或更短）的中文段落数组。
 *
 * 条数对不上的批次整批丢弃：宁可那几段只显示英文原文，也不要把错位的译文
 * 拼到别的段落上去。
 */
export async function translateParagraphs(paragraphs: string[]): Promise<string[]> {
  const config = readConfig();
  const input: string[] = [];
  let chars = 0;
  for (const paragraph of paragraphs) {
    if (input.length >= MAX_TRANSLATED_PARAGRAPHS) break;
    // 至少留一段，否则首段超长时整篇一段都不翻
    if (input.length > 0 && chars + paragraph.length > MAX_TRANSLATED_CHARS) break;
    input.push(paragraph);
    chars += paragraph.length;
  }
  if (!config || input.length === 0) return [];

  const output: string[] = [];
  for (let i = 0; i < input.length; i += PARAGRAPHS_PER_CALL) {
    const batch = input.slice(i, i + PARAGRAPHS_PER_CALL);
    try {
      const prompt = `把下面的英文段落逐段译成简体中文。

要求：
- 输入是 JSON 字符串数组，输出必须是与输入等长的 JSON 字符串数组
- 不合并、不拆分、不省略任何一段；顺序与输入完全一致
- 只输出 JSON 数组本身，不要代码块标记、不要任何解释
- 术语按中国供应链金融行业习惯：factoring=保理，reverse factoring=反向保理，receivables finance=应收账款融资，supply chain finance=供应链金融，forfaiting=福费廷，invoice discounting=发票贴现，working capital=营运资金，anchor buyer=核心买方
- 人名、机构名、产品名保留原文

输入：
${JSON.stringify(batch, null, 0)}`;
      const raw = await chat(config, prompt);
      const jsonText = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
      const parsed = JSON.parse(jsonText);
      if (!Array.isArray(parsed) || parsed.length !== batch.length) {
        console.warn(`  ⚠ 段落翻译条数不符（期望 ${batch.length}，得到 ${Array.isArray(parsed) ? parsed.length : '非数组'}），整批弃用`);
        output.push(...batch.map(() => ''));
        continue;
      }
      output.push(...parsed.map((item) => (typeof item === 'string' ? item.trim() : '')));
    } catch (error) {
      console.warn(`  ⚠ 段落翻译失败（第 ${i + 1}–${i + batch.length} 段）：${(error as Error).message}`);
      output.push(...batch.map(() => ''));
    }
  }
  return output;
}

/**
 * 一次译完标题和正文。给 enrich 用。
 *
 * 标题为空时用原文兜底，正文逐段失败时对应段留空（原文照样显示）。
 */
export async function translateArticle(
  title: string,
  paragraphs: string[]
): Promise<{ title: string | null; paragraphs: string[] }> {
  const [translatedTitle, translatedParagraphs] = await Promise.all([
    translateTitle(title),
    translateParagraphs(paragraphs),
  ]);
  return { title: translatedTitle, paragraphs: translatedParagraphs };
}
