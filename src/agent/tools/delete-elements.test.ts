/**
 * delete_elements 工具的行为契约。
 *
 * 这是**唯一一个会毁掉用户东西**的工具，所以除了常规校验，还钉死三件事：
 *   1. 它必须 `requiresConfirmation: true` —— 别的工具可以靠一键撤销兜底，这个不行。
 *   2. 删一个被连线连着的形状时，**连线一起走**，而且必须在消息里说出来 ——
 *      否则用户看到的是一条消失得莫名其妙的线。
 *   3. 只要有一个 id 不存在，整批不执行。删一半是最糟的结果：用户以为删干净了。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasDoc, CanvasStoreApi } from '../../types/canvas';
import { MAX_DELETE_ELEMENTS, deleteElementsTool } from './delete-elements';
import { createToolRegistry } from './registry';
import type { ToolContext, ToolError, ToolResult, ValidationIssue, ValidationResult } from '../protocol';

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

/** 直接跑 validate。校验要读画布（判断 id 存不存在），所以需要一个真 store。 */
function errorsOf(args: unknown, canvas: CanvasStoreApi = fixtureStore()): ValidationIssue[] {
  const v: ValidationResult<unknown> = deleteElementsTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

function passed(args: unknown, canvas: CanvasStoreApi = fixtureStore()): boolean {
  return deleteElementsTool.validate(args, makeCtx(canvas)).ok;
}

/** 走 registry 调 —— 模型真实的路径。 */
async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(deleteElementsTool);
  return reg.invoke({ id: 'call-1', name: 'delete_elements', arguments: args }, makeCtx(canvas));
}

function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，但它成功了：${JSON.stringify(r.data)}`);
  return r.error;
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

function idsOf(store: CanvasStoreApi): string[] {
  return store.listElements().map((el) => el.id);
}

/* ============================================================ 入参校验 ==== */

describe('delete_elements · 入参校验', () => {
  it('不是对象 → 报在 ids 上', () => {
    const errors = errorsOf('n1');
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('ids');
    expect(errors[0]!.code).toBe('VALIDATION_FAILED');
  });

  it('没给 ids → 报错', () => {
    expect(errorsOf({})[0]!.path).toBe('ids');
  });

  it('ids 不是数组 → 报错', () => {
    const errors = errorsOf({ ids: 'n1' });
    expect(errors[0]!.path).toBe('ids');
    expect(errors[0]!.message).toContain('数组');
  });

  it('ids 是空数组 → 报错（调用它没有意义）', () => {
    const errors = errorsOf({ ids: [] });
    expect(errors[0]!.path).toBe('ids');
    expect(errors[0]!.message).toContain('至少');
  });

  it('ids 里混进非字符串 → path 精确指到那个下标', () => {
    const errors = errorsOf({ ids: ['n1', 42] });
    expect(errors.map((e) => e.path)).toContain('ids[1]');
  });

  it('ids 里混进空字符串 → 报错', () => {
    const errors = errorsOf({ ids: ['n1', '  '] });
    expect(errors.map((e) => e.path)).toContain('ids[1]');
  });

  it(`超过 ${MAX_DELETE_ELEMENTS} 个 → LIMIT_EXCEEDED`, () => {
    const many = Array.from({ length: MAX_DELETE_ELEMENTS + 1 }, (_, i) => `x${i}`);
    const errors = errorsOf({ ids: many });
    expect(errors[0]!.code).toBe('LIMIT_EXCEEDED');
  });

  it('重复的 id 自动去重，不算错', () => {
    expect(passed({ ids: ['n1', 'n1', 'n1'] })).toBe(true);
  });

  it('id 不存在 → ELEMENT_NOT_FOUND，并把缺的那些列出来', () => {
    const errors = errorsOf({ ids: ['n1', 'ghost', 'phantom'] });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
    expect(errors[0]!.message).toContain('ghost');
    expect(errors[0]!.message).toContain('phantom');
    expect(errors[0]!.message).not.toContain('n1'); // 存在的那个不许被冤枉
  });

  it('存在 + 不存在混着给 → 整批不通过', () => {
    expect(errorsOf({ ids: ['s1', 'n1', 'ghost'] })).toHaveLength(1);
  });

  it('全都在 → 通过', () => {
    expect(passed({ ids: ['s1', 'n1'] })).toBe(true);
  });

  it('删 twisted 的 id（如 "constructor"）不会误判为存在', () => {
    const errors = errorsOf({ ids: ['constructor'] });
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
  });
});

/* ================================================================ 执行 ==== */

describe('delete_elements · 执行', () => {
  it('删掉一个便签：画布少一个，patch 是一条 remove', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['n1'] }));

    expect(idsOf(store)).toHaveLength(6);
    expect(store.getElement('n1')).toBeUndefined();

    const ops = r.patch!.ops;
    expect(ops).toHaveLength(1);
    expect(ops[0]!.kind).toBe('remove');
  });

  it('删掉一个被连线连着的形状：连线一起走', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['s2'] })); // s2 上挂着 c1 和 c2

    expect(idsOf(store).sort()).toEqual(['n1', 's1', 's3', 't1']);
    expect(r.data).toMatchObject({ deleted: ['s2'], cascaded: ['c1', 'c2'], count: 1 });
  });

  it('级联删掉的连线必须在消息里说出来', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['s2'] }));

    expect(r.message).toContain('c1');
    expect(r.message).toContain('c2');
    expect(r.message).toContain('连线');
  });

  it('有一个 id 不存在 → 一个都不许删', async () => {
    const store = fixtureStore();
    const r = await call(store, { ids: ['s1', 'ghost'] });

    expect(expectFail(r).code).toBe('ELEMENT_NOT_FOUND');
    expect(idsOf(store)).toHaveLength(7); // 原封不动
    expect(r.patch).toBeNull();
  });

  it('批量删除按给的顺序删', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['t1', 'n1'] }));

    expect(r.data).toMatchObject({ deleted: ['t1', 'n1'], count: 2 });
    expect(idsOf(store)).toHaveLength(5);
  });

  it('重复给的 id 只删一次', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['n1', 'n1'] }));

    expect(r.data).toMatchObject({ deleted: ['n1'], count: 1 });
    expect(idsOf(store)).toHaveLength(6);
  });

  it('message 里带人话标签，不是光秃秃一串 id', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['s1'] }));

    expect(r.message).toContain('删掉了');
    expect(r.message).toContain('s1');
    expect(r.message).toContain('开始'); // 元素上的文字
  });

  it('删掉的元素如果正在被选中，选中态里不留幽灵 id', async () => {
    const store = fixtureStore();
    store.setSelection(['n1', 's1']);
    expectOk(await call(store, { ids: ['n1'] }));

    expect(store.getSelection()).toEqual(['s1']);
  });

  it('删除后历史里能查到，而且可以撤销回来', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: ['s2'] }));

    expect(store.getHistory()).toHaveLength(1);

    store.undo();
    expect(idsOf(store).sort()).toEqual(['c1', 'c2', 'n1', 's1', 's2', 's3', 't1']);
  });

  it('patch 的 source 是 agent', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['n1'] }));
    expect(r.patch!.source).toBe('agent');
  });

  it('用户自己删（actor 不是 agent）时 source 是 user', async () => {
    const store = fixtureStore();
    const reg = createToolRegistry();
    reg.register(deleteElementsTool);
    const r = await reg.invoke(
      { id: 'call-1', name: 'delete_elements', arguments: { ids: ['n1'] } },
      { canvas: store, actor: 'user:chen', now: () => FROZEN },
    );

    expect(expectOk(r).patch!.source).toBe('user');
  });
});

/* ============================================================== 元数据 ==== */

describe('delete_elements · 元数据', () => {
  it('名字、标题、描述都在', () => {
    expect(deleteElementsTool.name).toBe('delete_elements');
    expect(deleteElementsTool.title.length).toBeGreaterThan(0);
    expect(deleteElementsTool.description.length).toBeGreaterThan(20);
  });

  it('风险是 high，而且必须二次确认', () => {
    expect(deleteElementsTool.risk).toBe('high');
    expect(deleteElementsTool.requiresConfirmation).toBe(true);
  });

  it('描述里说清「删元素会连带删掉挂在它上面的连线」', () => {
    expect(deleteElementsTool.description).toContain('连线');
  });

  it('描述里提醒模型先确认 id 再删', () => {
    expect(deleteElementsTool.description).toMatch(/确认|核实|先看/);
  });

  it('ids 是必填，且是字符串数组', () => {
    const params = deleteElementsTool.parameters;
    expect(params.required).toEqual(['ids']);
    expect(params.properties.ids).toMatchObject({ type: 'array' });
    expect(params.properties.ids!.description).toBeTruthy();
  });
});
