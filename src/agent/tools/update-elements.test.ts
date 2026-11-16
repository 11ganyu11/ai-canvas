/**
 * update_elements 工具的行为契约。
 *
 * 模型改画布时最常犯的三个错，这个工具的校验层必须接得住：
 *   1. 把 `color` / `fill` 直接写在 patch 顶层（正确写法是 `style: { color }`）。
 *   2. 给连线改 `text`（连线只有 `label`），或者反过来给形状改 `label`。
 *   3. 在同一批里改同一个元素两次 —— 后一次会盖掉前一次，语义含糊。
 *
 * 这三条都要给出「你大概想写的是……」，而不是「字段不合法」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasDoc, CanvasStoreApi } from '../../types/canvas';
import { createToolRegistry } from './registry';
import { MAX_UPDATE_ELEMENTS, updateElementsTool } from './update-elements';
import type { ToolContext, ToolError, ToolResult, ValidationIssue, ValidationResult } from '../protocol';

/* ------------------------------------------------------------ 测试基建 ---- */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const FROZEN = new Date('2026-01-01T00:00:00.000Z');

function fixtureStore(): CanvasStoreApi {
  const doc = JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
  return createCanvasStore({ doc });
}

function makeCtx(canvas: CanvasStoreApi): ToolContext {
  return { canvas, actor: 'agent:mock', now: () => FROZEN };
}

function errorsOf(args: unknown, canvas: CanvasStoreApi = fixtureStore()): ValidationIssue[] {
  const v: ValidationResult<unknown> = updateElementsTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

function passed(args: unknown, canvas: CanvasStoreApi = fixtureStore()): boolean {
  return updateElementsTool.validate(args, makeCtx(canvas)).ok;
}

async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(updateElementsTool);
  return reg.invoke({ id: 'call-1', name: 'update_elements', arguments: args }, makeCtx(canvas));
}

function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，但它成功了：${JSON.stringify(r.data)}`);
  return r.error;
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

/** 只改一个元素时的简写。 */
function one(id: string, patch: unknown): unknown {
  return { updates: [{ id, patch }] };
}

function textOf(store: CanvasStoreApi, id: string): string {
  const el = store.getElement(id);
  if (el === undefined) throw new Error(`画布上没有 ${id}`);
  if (el.type === 'connector') throw new Error(`${id} 是连线`);
  return el.text;
}

function geom(store: CanvasStoreApi, id: string): { x: number; y: number; width: number; height: number } {
  const el = store.getElement(id);
  if (el === undefined) throw new Error(`画布上没有 ${id}`);
  if (el.type === 'connector') throw new Error(`${id} 是连线`);
  return { x: el.x, y: el.y, width: el.width, height: el.height };
}

/* ============================================================ 入参校验 ==== */

describe('update_elements · 入参校验', () => {
  it('不是对象 → 报错', () => {
    expect(errorsOf('s1')[0]!.path).toBe('updates');
  });

  it('缺 updates → 报错', () => {
    expect(errorsOf({})[0]!.path).toBe('updates');
  });

  it('updates 不是数组 → 报错', () => {
    expect(errorsOf({ updates: {} })[0]!.message).toContain('数组');
  });

  it('updates 是空数组 → 报错', () => {
    expect(errorsOf({ updates: [] })[0]!.message).toContain('至少');
  });

  it(`超过 ${MAX_UPDATE_ELEMENTS} 条 → LIMIT_EXCEEDED`, () => {
    const many = Array.from({ length: MAX_UPDATE_ELEMENTS + 1 }, () => ({ id: 's1', patch: { text: 'x' } }));
    expect(errorsOf({ updates: many })[0]!.code).toBe('LIMIT_EXCEEDED');
  });

  it('某一条不是对象 → path 指到那条', () => {
    expect(errorsOf({ updates: [{ id: 's1', patch: { text: 'a' } }, 7] }).map((e) => e.path)).toContain('updates[1]');
  });

  it('缺 id → path 是 updates[0].id', () => {
    expect(errorsOf({ updates: [{ patch: { text: 'a' } }] })[0]!.path).toBe('updates[0].id');
  });

  it('id 是空字符串 → 报错', () => {
    expect(errorsOf(one('  ', { text: 'a' }))[0]!.path).toBe('updates[0].id');
  });

  it('id 不存在 → ELEMENT_NOT_FOUND', () => {
    const errors = errorsOf(one('ghost', { text: 'a' }));
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
    expect(errors[0]!.message).toContain('ghost');
  });

  it('缺 patch → path 是 updates[0].patch', () => {
    expect(errorsOf({ updates: [{ id: 's1' }] })[0]!.path).toBe('updates[0].patch');
  });

  it('patch 不是对象 → 报错', () => {
    expect(errorsOf(one('s1', 'red'))[0]!.path).toBe('updates[0].patch');
  });

  it('patch 是空对象 → 说清「什么都没让你改」', () => {
    const errors = errorsOf(one('s1', {}));
    expect(errors[0]!.path).toBe('updates[0].patch');
    expect(errors[0]!.message).toContain('没有');
  });

  it('把 color 写在顶层 → 明确告诉模型该写 style.color', () => {
    const errors = errorsOf(one('s1', { color: '#f00' }));
    const joined = errors.map((e) => e.message).join(' ');
    expect(joined).toContain('color');
    expect(joined).toContain('style');
  });

  it('顶层写了未知字段 → 把可用字段列出来', () => {
    const errors = errorsOf(one('s1', { foo: 1 }));
    expect(errors[0]!.message).toContain('foo');
    expect(errors[0]!.message).toContain('text');
  });

  it('给 text 元素把 text 改成空白 → EMPTY_TEXT', () => {
    expect(errorsOf(one('t1', { text: '   ' }))[0]!.code).toBe('EMPTY_TEXT');
  });

  it('给 note 元素把 text 改成空白 → EMPTY_TEXT', () => {
    expect(errorsOf(one('n1', { text: '' }))[0]!.code).toBe('EMPTY_TEXT');
  });

  it('给连线改 text → 提示它只有 label', () => {
    const errors = errorsOf(one('c1', { text: '是' }));
    expect(errors[0]!.message).toContain('label');
  });

  it('给形状改 label → 提示形状没有 label', () => {
    const errors = errorsOf(one('s1', { label: '开始' }));
    expect(errors[0]!.message).toContain('label');
  });

  it('给连线改坐标 → 报错（连线没有自己的位置）', () => {
    const errors = errorsOf(one('c1', { x: 10 }));
    expect(errors[0]!.message).toContain('x');
  });

  it('给形状改 from/to → 报错', () => {
    const errors = errorsOf(one('s1', { from: { x: 0, y: 0 } }));
    expect(errors[0]!.message).toContain('from');
  });

  it('坐标超出范围 → OUT_OF_BOUNDS', () => {
    expect(errorsOf(one('s1', { x: 999_999 }))[0]!.code).toBe('OUT_OF_BOUNDS');
  });

  it('width 是 0 → OUT_OF_BOUNDS', () => {
    expect(errorsOf(one('s1', { width: 0 }))[0]!.code).toBe('OUT_OF_BOUNDS');
  });

  it('width 是负数 → OUT_OF_BOUNDS', () => {
    expect(errorsOf(one('s1', { width: -30 }))[0]!.code).toBe('OUT_OF_BOUNDS');
  });

  it('rotation 不是数字 → 报错', () => {
    expect(errorsOf(one('s1', { rotation: '斜一点' }))[0]!.path).toBe('updates[0].patch.rotation');
  });

  it('同一个元素在一批里出现两次 → 报错（后一次会盖掉前一次）', () => {
    const errors = errorsOf({
      updates: [
        { id: 's1', patch: { text: 'a' } },
        { id: 's1', patch: { x: 1 } },
      ],
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('updates[1].id');
    expect(errors[0]!.message).toContain('s1');
  });

  it('shape 给了个不认识的形状 → 报错', () => {
    // 别用 triangle / hexagon 这些 —— 它们在 SHAPE_KINDS 里，是合法形状了。
    expect(errorsOf(one('s1', { shape: 'star' }))[0]!.message).toContain('star');
  });

  it('一次改多个不同元素 → 通过', () => {
    expect(
      passed({
        updates: [
          { id: 's1', patch: { text: '起点' } },
          { id: 'n1', patch: { text: '改过的便签' } },
        ],
      }),
    ).toBe(true);
  });
});

/* ================================================================ 执行 ==== */

describe('update_elements · 执行', () => {
  it('改文本 → 画布真的变了', async () => {
    const store = fixtureStore();
    expectOk(await call(store, one('s1', { text: '起点' })));

    expect(textOf(store, 's1')).toBe('起点');
  });

  it('改坐标和尺寸 → 画布真的变了', async () => {
    const store = fixtureStore();
    expectOk(await call(store, one('s3', { x: 500, y: 700, width: 200 })));

    expect(geom(store, 's3')).toMatchObject({ x: 500, y: 700, width: 200, height: 60 });
  });

  it('改样式（style.fill）→ 画布真的变了', async () => {
    const store = fixtureStore();
    expectOk(await call(store, one('s1', { style: { fill: '#e0f2fe' } })));

    const el = store.getElement('s1');
    expect(el?.style?.fill).toBe('#e0f2fe');
  });

  it('改连线的 label → 画布真的变了', async () => {
    const store = fixtureStore();
    expectOk(await call(store, one('c1', { label: '提交' })));

    const el = store.getElement('c1');
    expect(el?.type === 'connector' && el.label).toBe('提交');
  });

  it('一批改多个 → 都生效，patch 条数对得上', async () => {
    const store = fixtureStore();
    const r = expectOk(
      await call(store, {
        updates: [
          { id: 's1', patch: { text: '起点' } },
          { id: 's3', patch: { text: '终点' } },
        ],
      }),
    );

    expect(textOf(store, 's1')).toBe('起点');
    expect(textOf(store, 's3')).toBe('终点');
    expect(r.patch!.ops).toHaveLength(2);
    expect(r.patch!.ops.every((op) => op.kind === 'update')).toBe(true);
  });

  it('有一条不合法 → 一个都不许改', async () => {
    const store = fixtureStore();
    const r = await call(store, {
      updates: [
        { id: 's1', patch: { text: '起点' } },
        { id: 'ghost', patch: { text: 'x' } },
      ],
    });

    expect(expectFail(r).code).toBe('ELEMENT_NOT_FOUND');
    expect(textOf(store, 's1')).toBe('开始'); // 原样
    expect(r.patch).toBeNull();
  });

  it('update 的 op 带 before / after 全量快照（撤销靠它）', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, one('s1', { text: '起点' })));

    const op = r.patch!.ops[0]!;
    if (op.kind !== 'update') throw new Error('不是 update');
    expect(op.before).toMatchObject({ id: 's1', text: '开始' });
    expect(op.after).toMatchObject({ id: 's1', text: '起点' });
  });

  it('撤销能精确还原成原来的样子', async () => {
    const store = fixtureStore();
    const before = JSON.stringify(store.getElement('s1'));

    expectOk(await call(store, one('s1', { text: '起点', x: 999 })));
    store.undo();

    expect(JSON.stringify(store.getElement('s1'))).toBe(before);
  });

  it('message 是人话，带上 id 和改了什么', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, one('s1', { text: '起点' })));

    expect(r.message).toContain('s1');
    expect(r.message).toMatch(/改|更新/);
  });

  it('patch 的 source 是 agent', async () => {
    const store = fixtureStore();
    expect(expectOk(await call(store, one('s1', { text: 'x' }))).patch!.source).toBe('agent');
  });

  it('store 层的结构错误能无损传到模型（连线端点指向不存在的元素）', async () => {
    const store = fixtureStore();
    const r = await call(store, one('c1', { from: { kind: 'element', elementId: 'ghost' } }));

    expect(expectFail(r).code).toBe('ELEMENT_NOT_FOUND');
    expect(store.getElement('c1')).toBeDefined();
  });
});

/* ============================================================== 元数据 ==== */

describe('update_elements · 元数据', () => {
  it('名字、标题、描述都在', () => {
    expect(updateElementsTool.name).toBe('update_elements');
    expect(updateElementsTool.title.length).toBeGreaterThan(0);
    expect(updateElementsTool.description.length).toBeGreaterThan(20);
  });

  it('风险是 medium，不需要二次确认（可精确撤销）', () => {
    expect(updateElementsTool.risk).toBe('medium');
    expect(updateElementsTool.requiresConfirmation).toBe(false);
  });

  it('描述里说清「颜色这类样式写在 style 里」', () => {
    expect(updateElementsTool.description).toContain('style');
  });

  it('描述里说清「连线用 label，形状用 text」', () => {
    expect(updateElementsTool.description).toContain('label');
  });

  it('updates 是必填，且是数组', () => {
    const params = updateElementsTool.parameters;
    expect(params.required).toEqual(['updates']);
    expect(params.properties.updates).toMatchObject({ type: 'array' });
    expect(params.properties.updates!.description).toBeTruthy();
  });
});
