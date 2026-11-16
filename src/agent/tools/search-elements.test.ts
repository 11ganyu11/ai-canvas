/**
 * search_elements 工具的行为契约。
 *
 * 它和别的工具最大的不同：**它不改画布**。所以除了常规校验，还钉死两件事：
 *   1. `patch` 必须是 null，而且调用前后画布和操作日志一个字节都不能变 ——
 *      一个「只读」工具如果偷偷写了什么，是最难查的那种 bug。
 *   2. 找不到东西不是错误。返回 success + 空列表 + 一句人话，模型才知道
 *      「画布上确实没有」，而不是「我调错了工具」而反复重试。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import { createKeywordRetriever } from '../context/retriever';
import type { CanvasDoc, CanvasStoreApi } from '../../types/canvas';
import type { ToolContext, ToolResult, ValidationIssue, ValidationResult } from '../protocol';
import { createToolRegistry } from './registry';
import { MAX_SEARCH_RESULTS, createSearchElementsTool, searchElementsTool } from './search-elements';

/* ------------------------------------------------------------ 测试基建 ---- */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const FROZEN = new Date('2026-01-01T00:00:00.000Z');

function fixtureStore(): CanvasStoreApi {
  const doc = JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
  return createCanvasStore({ doc });
}

function makeCtx(canvas: CanvasStoreApi = fixtureStore()): ToolContext {
  return { canvas, actor: 'agent:mock', now: () => FROZEN };
}

function errorsOf(args: unknown, canvas: CanvasStoreApi = fixtureStore()): ValidationIssue[] {
  const v: ValidationResult<unknown> = searchElementsTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

/** 走 registry 调 —— 模型真实的路径。 */
async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(searchElementsTool);
  return reg.invoke({ id: 'call-1', name: 'search_elements', arguments: args }, makeCtx(canvas));
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

interface SearchData {
  query: string;
  matches: { id: string; type: string; text: string }[];
  count: number;
}

function dataOf(r: ToolResult): SearchData {
  return expectOk(r).data as SearchData;
}

/* ============================================================ 入参校验 ==== */

describe('search_elements · 入参校验', () => {
  it('不是对象 → 报错', () => {
    expect(errorsOf(null).length).toBeGreaterThan(0);
    expect(errorsOf('查一下').length).toBeGreaterThan(0);
    expect(errorsOf([]).length).toBeGreaterThan(0);
  });

  it('缺 query → path 指向 query', () => {
    expect(errorsOf({})[0]?.path).toBe('query');
  });

  it('query 不是字符串 → 报错', () => {
    expect(errorsOf({ query: 42 })[0]?.path).toBe('query');
    expect(errorsOf({ query: null })[0]?.path).toBe('query');
  });

  it('query 是空的或只有空白 → 报错，消息里说清楚为什么不能空', () => {
    for (const bad of ['', '   ', '\n\t']) {
      const errors = errorsOf({ query: bad });
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0]?.message).toMatch(/空|写点|什么/);
    }
  });

  it('limit 给了个不是数字的东西 → 报错', () => {
    expect(errorsOf({ query: '开始', limit: 'many' })[0]?.path).toBe('limit');
  });

  it('limit 是小数或负数 → 报错', () => {
    expect(errorsOf({ query: '开始', limit: 1.5 })[0]?.path).toBe('limit');
    expect(errorsOf({ query: '开始', limit: -1 })[0]?.path).toBe('limit');
    expect(errorsOf({ query: '开始', limit: 0 })[0]?.path).toBe('limit');
  });

  it('limit 超过上限 → 报错，消息里给出上限', () => {
    const errors = errorsOf({ query: '开始', limit: MAX_SEARCH_RESULTS + 1 });
    expect(errors[0]?.code).toBe('LIMIT_EXCEEDED');
    expect(errors[0]?.message).toContain(String(MAX_SEARCH_RESULTS));
  });

  it('合法入参直接通过，并且把 limit 落到默认值', () => {
    const v = searchElementsTool.validate({ query: '  开始  ' }, makeCtx());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.value).toEqual({ query: '开始', limit: undefined });
  });
});

/* ============================================================== 执行 ==== */

describe('search_elements · 执行', () => {
  it('按文字找到元素，data 里有 id / 类型 / 文字', async () => {
    const data = dataOf(await call(fixtureStore(), { query: '凭证' }));
    expect(data.matches.map((m) => m.id)).toEqual(['s2']);
    expect(data.matches[0]?.text).toBe('凭证有效？');
    expect(data.count).toBe(1);
    expect(data.query).toBe('凭证');
  });

  it('用户说一整句话也能命中 —— 这是它比「按 id 找」有用的地方', async () => {
    const data = dataOf(await call(fixtureStore(), { query: '把开始那个框删掉' }));
    expect(data.matches.map((m) => m.id)).toContain('s1');
  });

  it('按类型名找：问「便签」能找到便签', async () => {
    const data = dataOf(await call(fixtureStore(), { query: '便签' }));
    expect(data.matches.map((m) => m.id)).toEqual(['n1']);
  });

  it('limit 生效', async () => {
    const data = dataOf(await call(fixtureStore(), { query: '形状', limit: 2 }));
    expect(data.matches).toHaveLength(2);
  });

  it('limit 省略时用默认值，不是一个很大的数字', async () => {
    const data = dataOf(await call(fixtureStore(), { query: '形状' }));
    expect(data.matches.length).toBeLessThanOrEqual(MAX_SEARCH_RESULTS);
  });

  it('找不到不是错误：成功 + 空列表 + 一句人话', async () => {
    const r = expectOk(await call(fixtureStore(), { query: '数据库索引优化' }));
    const data = r.data as SearchData;
    expect(data.matches).toEqual([]);
    expect(data.count).toBe(0);
    expect(r.message).toMatch(/没有|找不到/);
    // 消息里要带上查的是什么，否则用户不知道 Agent 到底找过什么
    expect(r.message).toContain('数据库索引优化');
  });

  it('找到时说清楚找了几个、都是谁', async () => {
    const r = expectOk(await call(fixtureStore(), { query: '形状' }));
    expect(r.message).toMatch(/3/);
    expect(r.message).toContain('s1');
  });

  it('patch 是 null —— 它不改画布', async () => {
    expect(expectOk(await call(fixtureStore(), { query: '开始' })).patch).toBeNull();
  });

  it('调用前后画布和操作日志一个字节都没变', async () => {
    const store = fixtureStore();
    const before = JSON.stringify(store.getDoc());
    await call(store, { query: '形状' });
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(store.getLog()).toHaveLength(0);
    expect(store.getHistory()).toHaveLength(0);
  });

  it('空画布上查什么都是「没找到」，不报错', async () => {
    const store = createCanvasStore({
      doc: { ...JSON.parse(JSON.stringify(fixtureStore().getDoc())), elements: [] } as CanvasDoc,
    });
    const data = dataOf(await call(store, { query: '开始' }));
    expect(data.matches).toEqual([]);
  });

  it('检索器可以换 —— 换成语义检索时工具本身一行都不用改', async () => {
    const fake = {
      kind: 'semantic' as const,
      search: async (): Promise<never[]> => [],
    };
    const tool = createSearchElementsTool(fake);
    const r = await tool.execute({ query: '随便什么', limit: undefined }, makeCtx());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.data as SearchData).matches).toEqual([]);
  });

  it('真的用上了传进来的检索器，不是内置的那个', async () => {
    const seen: string[] = [];
    const spy = {
      kind: 'semantic' as const,
      search: async (q: string): Promise<never[]> => {
        seen.push(q);
        return [];
      },
    };
    await createSearchElementsTool(spy).execute({ query: '甲', limit: 3 }, makeCtx());
    expect(seen).toEqual(['甲']);
  });
});

/* ============================================================ 元数据 ==== */

describe('search_elements · 元数据', () => {
  it('risk 是 low，不需要二次确认 —— 只看不写没有风险', () => {
    expect(searchElementsTool.risk).toBe('low');
    expect(searchElementsTool.requiresConfirmation).toBe(false);
  });

  it('描述里必须说清楚「只读、不改画布」，否则模型会怕它', () => {
    expect(searchElementsTool.description).toMatch(/不会改|不改|只读/);
  });

  it('描述里要点出它比「把整张画布列一遍」更该用的场合', () => {
    expect(searchElementsTool.description).toMatch(/找|查/);
  });

  it('入参 schema 是 object，query 必填，且不接受多余字段', () => {
    expect(searchElementsTool.parameters.type).toBe('object');
    expect(searchElementsTool.parameters.required).toEqual(['query']);
    expect(searchElementsTool.parameters.additionalProperties).toBe(false);
  });

  it('有中文短名和名字', () => {
    expect(searchElementsTool.name).toBe('search_elements');
    expect(searchElementsTool.title.length).toBeGreaterThan(0);
  });

  it('默认那一个用的是关键词检索器', () => {
    expect(searchElementsTool.name).toBe(createSearchElementsTool(createKeywordRetriever()).name);
  });
});
