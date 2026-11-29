import { upstreamFor } from '../agent/runtime/upstream';
import type { ModelConfig } from './model-config';
import { pickSuggestions, type SuggestionFacts } from './suggestions';

/**
 * 「试试这几句」交给模型现想。
 *
 * 本地池子（`suggestions.ts`）有它的用处 —— 没网、没填 key、Mock 模式下界面
 * 不能空着；但**池子是有限的**，看两次就发现翻来覆去那几句，用户会把整块
 * 当装饰。所以这里加一层：能联网就让模型读一遍画布，现写四句。
 *
 * 三条设计约束：
 * 1. **永不阻塞界面**：先立刻显示本地挑的四句，AI 的四句回来了再替换 ——
 *    等两秒才出现建议，比给旧建议糟。
 * 2. **永不抛**：任何失败（没 key / 401 / 超时 / 返回一堆废话）都退回本地，
 *    调用方拿到的永远是「可以直接渲染的几条」。
 * 3. **只要短句**：模型很爱写「你可以考虑……」这种长句和 markdown 列表，
 *    解析时按长度和格式狠狠过滤。
 */

export type SuggestionSource = 'ai' | 'local' | 'fallback';

export interface SuggestionRequestResult {
  items: string[];
  source: SuggestionSource;
}

export interface SuggestionRequestFacts extends SuggestionFacts {
  /** 最近几条改动的摘要（按时间正序），给模型一点「刚才在忙什么」。 */
  recent?: readonly string[];
  /** 画布标题。 */
  title?: string;
  /** 上一次给过的那几句 —— 换一批时明确要求别重复。 */
  avoid?: readonly string[];
}

export const SUGGESTION_SYSTEM_PROMPT = [
  '你是一个画布产品的助手，任务是给用户写 4 句「他接下来可能想做的事」。',
  '',
  '要求：',
  '- 每句 8 到 26 个汉字，动词开头，说清做什么，不解释理由。',
  '- 必须和这张画布的现状有关：空画布就教他画点什么；已经有内容就提整理、补分支、加标题、导出这类具体的下一步。',
  '- 4 句要**方向各不相同**（比如一句画图、一句整理、一句改样子、一句带走），不要四句都是「画一张…」。',
  '- 不要问句，不要「你可以」「建议」这类前缀，不要编号，不要 markdown，不要引号。',
  '- 用户如果提供了「上一次给过」，这次必须换角度：别只是把同一件事换个说法。',
  '- 不要解释、不要自检、不要复述要求。',
  '- 只输出一个 JSON 数组，形如 ["…","…","…","…"]，不要任何其他文字。',
].join('\n');

/** 把画布现状写成人话，给模型看。 */
export function describeFactsForModel(facts: SuggestionRequestFacts): string {
  const parts: string[] = [];
  parts.push(`画布标题：${facts.title === undefined || facts.title === '' ? '（没有）' : facts.title}`);
  parts.push(`元素数量：${facts.elementCount}（连线 ${facts.connectorCount} 条）`);

  const typeLabels: Record<string, string> = { text: '文本', shape: '形状', note: '便签', connector: '连线' };
  const breakdown = Object.entries(facts.countsByType)
    .filter(([, count]) => (count ?? 0) > 0)
    .map(([type, count]) => `${typeLabels[type] ?? type} ${count ?? 0}`)
    .join('、');
  parts.push(`构成：${breakdown === '' ? '空' : breakdown}`);

  if (facts.elementCount === 0) parts.push('现状：画布是空的。');
  if (facts.connectorCount === 0 && facts.elementCount > 0) parts.push('现状：一条连线都还没有，元素之间没有关系。');

  if (facts.findingKinds.length > 0) {
    const labels: Record<string, string> = {
      duplicate: '有内容重复的元素',
      overlap: '有元素互相压住',
      isolated: '有没连任何线的孤立元素',
      nearly_aligned: '有几处差一点就对齐',
      hierarchy: '有箭头从下往上指，层级像是反的',
    };
    parts.push(`体检发现：${facts.findingKinds.map((kind) => labels[kind] ?? kind).join('；')}`);
  } else if (facts.elementCount > 0) {
    parts.push('体检发现：没什么问题。');
  }

  parts.push(`改动历史：${facts.historyCount} 条`);
  if (facts.selectionCount > 0) parts.push(`用户现在选中了 ${facts.selectionCount} 个元素`);
  if (facts.recent !== undefined && facts.recent.length > 0) {
    parts.push(`最近做的事：${facts.recent.slice(-3).join('；')}`);
  }
  if (facts.avoid !== undefined && facts.avoid.length > 0) {
    parts.push(`上一次给过下面这几句，这次别重复（换个方向或换个角度）：\n- ${facts.avoid.join('\n- ')}`);
  }
  return parts.join('\n');
}

/**
 * 从模型的回答里抠出那几句。
 *
 * 模型的实际表现（实测）：大部分时候给标准 JSON 数组，偶尔少一个右括号、
 * 偶尔多一个逗号、偶尔干脆写成「1. … 2. …」。所以这里**两条路都走**：
 * 先按 JSON 读一遍，再把文本按行和 `","` 切开读一遍，取并集 —— 只信 JSON
 * 的话，一个括号写坏就白丢了四句。
 */
export function parseSuggestions(raw: string): string[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  const text = raw.replace(/```[a-zA-Z]*\n?/gu, '').trim();

  const collected: string[] = [];

  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start !== -1 && end > start) {
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed)) {
        collected.push(...parsed.filter((item): item is string => typeof item === 'string'));
      }
    } catch {
      // 括号写坏了，下面按行兜底
    }
  }

  // 去掉方括号再切：`["a","b"` 这种截断的也能切成两条
  const candidates = text
    .replace(/[[\]]/gu, '\n')
    .split(/\n+|"\s*,\s*"/u)
    .map((line) => line.replace(/^[\s\-*•]+/u, '').replace(/^\d+[.、)]\s*/u, ''))
    .map((line) => line.replace(/^["'「『]|["'」』]$/gu, ''))
    .filter((line) => line.trim() !== '');

  const prose = /^(我觉得|你可以|建议|首先|其次|这是因为|当然)/u;
  /** 模型「自言自语」的痕迹：带冒号/等号的检查过程、报字数、复述要求。 */
  const meta = /[：:=]/u;
  const selfCheck = /(检查|核对|校验|长度|字数|符合要求|OK|没问题)/iu;

  const wholeProse =
    candidates.length <= 1 &&
    (candidates.some((line) => /[。！？]$/u.test(line)) || candidates.some((line) => prose.test(line)));
  if (wholeProse) return [];

  // 一行一行地扔掉「不是建议」的行：带冒号的多半是它在列要点或自检，
  // 「检查…OK」是它在核对自己的输出 —— 这些混进气泡里会显得产品很傻。
  const usable = candidates.filter((line) => !prose.test(line) && !meta.test(line) && !selfCheck.test(line));
  collected.push(...usable);

  if (collected.length === 0) return [];
  return cleanup(collected);
}

function cleanup(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    // 模型经常把 JSON 写坏（少一个方括号、多一个逗号），按行兜底时行首行尾
    // 会残留 `["` 这种碎片 —— 一律削掉，别让它出现在按钮上。
    const text = item
      .replace(/^[\s[\]"'「」『』,，]+/u, '')
      .replace(/[\s[\]"'「」『』,，]+$/u, '')
      .replace(/\s+/gu, ' ')
      .trim();
    // 太短的多半是「好的」「OK」，太长的是模型在解释而不是给建议
    if (text.length < 4 || text.length > 60) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    result.push(text);
    if (result.length >= 4) break;
  }
  return result;
}

export interface RequestSuggestionsOptions {
  config: ModelConfig;
  facts: SuggestionRequestFacts;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * 让模型现写四句。**任何情况下都返回能渲染的东西**。
 */
export async function requestSuggestions(options: RequestSuggestionsOptions): Promise<SuggestionRequestResult> {
  const local = pickSuggestions(options.facts);
  const { config } = options;

  // Mock 模式、或者还没填 key：连请求都不发（省掉一次注定失败的往返）
  if (config.useMock || config.apiKey.trim() === '') {
    return { items: local, source: 'local' };
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const endpoint = upstreamFor(config.baseUrl, '/chat/completions');
  try {
    const response = await doFetch(endpoint.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey.trim()}`,
        ...endpoint.headers,
      },
      body: JSON.stringify({
        model: config.model,
        // 温度调高：同样的画布每次要给出不同方向的建议
        temperature: 0.95,
        max_tokens: 400,
        stream: false,
        messages: [
          { role: 'system', content: SUGGESTION_SYSTEM_PROMPT },
          { role: 'user', content: describeFactsForModel(options.facts) },
        ],
      }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    if (!response.ok) return { items: local, source: 'fallback' };
    const payload: unknown = await response.json();
    const content = contentOf(payload);
    const items = parseSuggestions(content);
    if (items.length === 0) return { items: local, source: 'fallback' };
    // 模型只给了一两句就补齐：AI 的那几句放前面（它们是照着这张画布说的），
    // 空出来的位置用本地池子填 —— 一排三条比一排两条看着像没加载完。
    if (items.length >= 3) return { items, source: 'ai' };
    const filler = local.filter((text) => !items.includes(text));
    return { items: [...items, ...filler].slice(0, 4), source: 'ai' };
  } catch {
    return { items: local, source: 'fallback' };
  }
}

function contentOf(payload: unknown): string {
  if (typeof payload !== 'object' || payload === null) return '';
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return '';
  const first = choices[0] as { message?: { content?: unknown } };
  const content = first.message?.content;
  return typeof content === 'string' ? content : '';
}