/**
 * arrange_elements 工具的行为契约。
 *
 * 它是 P1「杂乱画布自动整理」的机械底座：模型负责判断**该整理哪些、整理成什么样**，
 * 这个工具负责**把坐标算对**。所以它的每一条规则都必须是确定性的 ——
 * 同样的输入必须得到同样的坐标，否则模型没法复查自己做了什么。
 *
 * 一个关键取舍：**连线不能摆**。连线的位置是由它两端的元素算出来的（`getElementBounds`
 * 对连线会去解端点），给它写 x/y 是没有意义的 —— 数据里根本没有这两个字段。
 * 所以 ids 里混进连线要在校验期就报错，并说清为什么。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import { getElementBounds, type CanvasDoc, type CanvasStoreApi, type Bounds } from '../../types/canvas';
import { MAX_ARRANGE_ELEMENTS, arrangeElementsTool } from './arrange-elements';
import { createToolRegistry } from './registry';
import type { ToolContext, ToolResult, ValidationIssue, ValidationResult } from '../protocol';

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
  const v: ValidationResult<unknown> = arrangeElementsTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

function passed(args: unknown, canvas: CanvasStoreApi = fixtureStore()): boolean {
  return arrangeElementsTool.validate(args, makeCtx(canvas)).ok;
}

async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(arrangeElementsTool);
  return reg.invoke({ id: 'call-1', name: 'arrange_elements', arguments: args }, makeCtx(canvas));
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r.ok ? (r as ToolResult & { ok: true }) : r;
}

function posOf(store: CanvasStoreApi, id: string): { x: number; y: number; width: number; height: number } {
  const el = store.getElement(id);
  if (!el) throw new Error(`画布上没有 ${id}`);
  if (el.type === 'connector') throw new Error(`${id} 是连线，没有坐标`);
  return { x: el.x, y: el.y, width: el.width, height: el.height };
}

function boundsOf(store: CanvasStoreApi, id: string): Bounds {
  const all = store.listElements();
  const byId = new Map(all.map((el) => [el.id, el]));
  const el = byId.get(id);
  if (!el) throw new Error(`画布上没有 ${id}`);
  return getElementBounds(el, (i) => byId.get(i));
}

function movesOf(r: ToolResult & { ok: true }): Array<{ id: string; from: { x: number; y: number }; to: { x: number; y: number } }> {
  return (r.data as { moved: Array<{ id: string; from: { x: number; y: number }; to: { x: number; y: number } }> }).moved;
}

/** fixture 里三个上下排布的形状：s1(120,140,160×60) / s2(120,260,160×80) / s3(120,400,160×60)。 */
const THREE = ['s1', 's2', 's3'];

/* ============================================================ 入参校验 ==== */

describe('arrange_elements · 入参校验', () => {
  it('不是对象 → 报错', () => {
    expect(errorsOf('排成一行')).toHaveLength(1);
  });

  it('缺 layout → 报错', () => {
    expect(errorsOf({ ids: THREE }).map((e) => e.path)).toContain('layout');
  });

  it('layout 不认识 → 报错并列出可用的', () => {
    const errors = errorsOf({ ids: THREE, layout: 'spiral' });
    expect(errors[0]!.path).toBe('layout');
    expect(errors[0]!.message).toContain('spiral');
    expect(errors[0]!.message).toContain('row');
  });

  it('ids 不是数组 → 报错', () => {
    expect(errorsOf({ ids: 's1,s2', layout: 'row' })[0]!.path).toBe('ids');
  });

  it('ids 是空数组 → 报错（空数组等于什么都没做）', () => {
    expect(errorsOf({ ids: [], layout: 'row' })[0]!.message).toContain('至少');
  });

  it('ids 里有不存在的元素 → ELEMENT_NOT_FOUND，并说出是哪个', () => {
    const errors = errorsOf({ ids: ['s1', 'ghost'], layout: 'row' });
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
    expect(errors[0]!.message).toContain('ghost');
  });

  it('ids 里有连线 → 报错，并说清连线的位置是算出来的', () => {
    const errors = errorsOf({ ids: ['s1', 'c1'], layout: 'row' });
    expect(errors[0]!.message).toContain('c1');
    expect(errors[0]!.message).toContain('连线');
    expect(errors[0]!.message).toMatch(/算出来|两端/);
  });

  it('ids 里有重复 → 自动去重，不算错', () => {
    expect(passed({ ids: ['s1', 's1', 's2'], layout: 'row' })).toBe(true);
  });

  it('ids 省略 → 合法（默认整理画布上全部非连线元素）', () => {
    expect(passed({ layout: 'row' })).toBe(true);
  });

  it(`ids 超过 ${MAX_ARRANGE_ELEMENTS} 个 → LIMIT_EXCEEDED`, () => {
    const many = Array.from({ length: MAX_ARRANGE_ELEMENTS + 1 }, () => 's1');
    expect(errorsOf({ ids: many, layout: 'row' })[0]!.code).toBe('LIMIT_EXCEEDED');
  });

  it('gap 非数字 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', gap: '大一点' })[0]!.path).toBe('gap');
  });

  it('gap 是负数 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', gap: -10 })[0]!.path).toBe('gap');
  });

  it('gap 是 0 → 合法（紧贴）', () => {
    expect(passed({ ids: THREE, layout: 'row', gap: 0 })).toBe(true);
  });

  it('gap 大到离谱 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', gap: 999_999 })[0]!.path).toBe('gap');
  });

  it('columns 不是整数 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'grid', columns: 2.5 })[0]!.path).toBe('columns');
  });

  it('columns 是 0 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'grid', columns: 0 })[0]!.path).toBe('columns');
  });

  it('columns 比元素个数还大 → 合法（自动压到元素个数）', () => {
    expect(passed({ ids: THREE, layout: 'grid', columns: 99 })).toBe(true);
  });

  it('非 grid 布局给了 columns → 合法（当没看见，不报错）', () => {
    expect(passed({ ids: THREE, layout: 'row', columns: 3 })).toBe(true);
  });

  it('order 不认识 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', order: 'random' })[0]!.path).toBe('order');
  });

  it('origin 不是对象 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', origin: 5 })[0]!.path).toBe('origin');
  });

  it('origin.x 不是有限数 → 报错', () => {
    expect(errorsOf({ ids: THREE, layout: 'row', origin: { x: Number.NaN, y: 0 } })[0]!.path).toBe('origin.x');
  });

  it('合法的最小参数 → 通过', () => {
    expect(passed({ ids: THREE, layout: 'row' })).toBe(true);
  });
});

/* ============================================================ 行与列 ==== */

describe('arrange_elements · row 与 column', () => {
  it('row：三个形状排成一行，y 全部对齐，x 依次让开宽度 + gap', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'row', gap: 40 }));

    expect(posOf(store, 's1')).toMatchObject({ x: 120, y: 140 });
    expect(posOf(store, 's2')).toMatchObject({ x: 320, y: 140 });
    expect(posOf(store, 's3')).toMatchObject({ x: 520, y: 140 });
  });

  it('row 的 y 对齐到整组的顶边（不是各自原来的 y）', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'row' }));

    const ys = THREE.map((id) => posOf(store, id).y);
    expect(new Set(ys).size).toBe(1);
    expect(ys[0]).toBe(140); // 原包围盒的 top
  });

  it('row 保持阅读顺序，不是把参数表里的顺序照抄', async () => {
    const store = fixtureStore();
    // 故意倒着给
    expectOk(await call(store, { ids: ['s3', 's1', 's2'], layout: 'row' }));

    const xs = THREE.map((id) => posOf(store, id).x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(posOf(store, 's1').x).toBeLessThan(posOf(store, 's2').x);
    expect(posOf(store, 's2').x).toBeLessThan(posOf(store, 's3').x);
  });

  it('column：从上到下，x 全部对齐', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'column', gap: 20 }));

    expect(posOf(store, 's1')).toMatchObject({ x: 120, y: 140 });
    expect(posOf(store, 's2')).toMatchObject({ x: 120, y: 220 }); // 140 + 60 + 20
    expect(posOf(store, 's3')).toMatchObject({ x: 120, y: 320 }); // 220 + 80 + 20
  });

  it('origin 指定后，整组从那个点开始摆', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'row', gap: 0, origin: { x: 1000, y: 2000 } }));

    expect(posOf(store, 's1')).toMatchObject({ x: 1000, y: 2000 });
    expect(posOf(store, 's2')).toMatchObject({ x: 1160, y: 2000 });
    expect(posOf(store, 's3')).toMatchObject({ x: 1320, y: 2000 });
  });
});

/* ================================================================ grid ==== */

describe('arrange_elements · grid', () => {
  it('两列：第二个放到第二列，第三个换行', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'grid', columns: 2, gap: 10 }));

    expect(posOf(store, 's1')).toMatchObject({ x: 120, y: 140 });
    expect(posOf(store, 's2')).toMatchObject({ x: 290, y: 140 }); // 120 + 160 + 10
    expect(posOf(store, 's3')).toMatchObject({ x: 120, y: 230 }); // 140 + 80(该行最高) + 10
  });

  it('列宽取该列最宽的元素，行高取该行最高的元素 —— 不重叠', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'grid', columns: 2, gap: 0 }));

    const s1 = posOf(store, 's1');
    const s2 = posOf(store, 's2');
    const s3 = posOf(store, 's3');

    expect(s2.x).toBeGreaterThanOrEqual(s1.x + s1.width); // 同一行不叠
    expect(s3.y).toBeGreaterThanOrEqual(s1.y + s1.height); // 换行不叠
    expect(s3.y).toBeGreaterThanOrEqual(s2.y + s2.height);
  });

  it('不给 columns → 按元素个数开平方自动定列数', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'grid', gap: 0 }));
    // ceil(sqrt(3)) = 2 → s2 在第一行第二列
    expect(posOf(store, 's2').y).toBe(posOf(store, 's1').y);
    expect(posOf(store, 's3').y).toBeGreaterThan(posOf(store, 's1').y);
  });

  it('columns 比元素多 → 压成一行', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'grid', columns: 99, gap: 0 }));

    const ys = THREE.map((id) => posOf(store, id).y);
    expect(new Set(ys).size).toBe(1);
  });
});

/* ============================================================== order ==== */

describe('arrange_elements · order', () => {
  it('默认 reading：同一「行」内按 x 从左到右', async () => {
    const store = fixtureStore();
    // s2(120,260) 和 n1(400,260) 的 y 相同，n1 应该在 s2 右边
    expectOk(await call(store, { ids: ['s2', 'n1'], layout: 'row', gap: 0 }));
    expect(posOf(store, 's2').x).toBeLessThan(posOf(store, 'n1').x);
  });

  it('默认 reading：y 差一点点算同一行，仍然从左到右', async () => {
    const store = fixtureStore();
    store.updateElements([{ id: 'n1', patch: { y: 250 } }]); // s2 的 y=260，差 10

    expectOk(await call(store, { ids: ['n1', 's2'], layout: 'row', gap: 0 }));
    // 原位置 s2 在 x=120、n1 在 x=400 → 同一行里 s2 排前面
    expect(posOf(store, 's2').x).toBe(120);
    expect(posOf(store, 'n1').x).toBe(280); // 120 + s2 的宽 160 + gap 0
  });

  it('order: z → 按 z 值排，不看位置', async () => {
    const store = fixtureStore();
    // z: t1=0, s1=10, s2=11, s3=12, n1=20
    expectOk(await call(store, { ids: THREE, layout: 'row', order: 'z', gap: 0 }));

    // s3 在 s2 右边（z 更大），即使它原来在最下面
    expect(posOf(store, 's2').x).toBeLessThan(posOf(store, 's3').x);
    expect(posOf(store, 's1').x).toBeLessThan(posOf(store, 's2').x);
  });
});

/* ================================================================ 执行 ==== */

describe('arrange_elements · 执行', () => {
  it('返回值里逐个列出了谁从哪移到哪', async () => {
    const store = fixtureStore();
    // 用 origin 保证三个都真的动（否则 s1 本来就在整组左上角，不会被记进 moved）
    const r = expectOk(await call(store, { ids: THREE, layout: 'row', gap: 40, origin: { x: 500, y: 600 } }));

    const moved = movesOf(r);
    expect(moved.map((m) => m.id).sort()).toEqual([...THREE].sort());

    const s2 = moved.find((m) => m.id === 's2')!;
    expect(s2.from).toEqual({ x: 120, y: 260 });
    expect(s2.to).toEqual({ x: 700, y: 600 }); // 500 + s1 的宽 160 + gap 40
  });

  it('patch 的 op 全是 update，撤销能把位置全还原', async () => {
    const store = fixtureStore();
    const before = THREE.map((id) => ({ id, ...posOf(store, id) }));

    const r = expectOk(await call(store, { ids: THREE, layout: 'row' }));
    expect(r.patch!.ops.length).toBeGreaterThan(0);
    // 只对真的动了的元素发 update（s1 本来就在整组左上角，它不动）
    expect(r.patch!.ops).toHaveLength(movesOf(r).length);
    expect(r.patch!.ops.every((op) => op.kind === 'update')).toBe(true);

    store.undo();
    expect(THREE.map((id) => ({ id, ...posOf(store, id) }))).toEqual(before);
  });

  it('已经在正确位置的元素不再产生 update —— 第二次整理是零改动', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { ids: THREE, layout: 'row' }));

    const r = expectOk(await call(store, { ids: THREE, layout: 'row' }));
    expect(movesOf(r)).toHaveLength(0);
    expect(r.patch?.ops ?? []).toHaveLength(0);
  });

  it('不传 ids → 整理画布上全部非连线元素，连线自己不动', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { layout: 'row' }));

    const movedIds = movesOf(r).map((m) => m.id).sort();
    // 5 个非连线元素里 t1 本来就在整组的左上角，不用动
    expect(movedIds).toEqual(['n1', 's1', 's2', 's3']);
    expect(movedIds).not.toContain('c1');

    // 连线的端点没被改
    const c1 = store.getElement('c1');
    if (c1?.type !== 'connector') throw new Error('c1 不是连线');
    expect(c1.from).toMatchObject({ elementId: 's1' });
    expect(c1.to).toMatchObject({ elementId: 's2' });
  });

  it('连线跟着两端的元素一起动 —— 它没有坐标，但它的包围盒变了', async () => {
    const store = fixtureStore();
    const before = boundsOf(store, 'c1');

    expectOk(await call(store, { ids: THREE, layout: 'row', gap: 40 }));

    const after = boundsOf(store, 'c1');
    expect(after).not.toEqual(before);
    // 新布局里 s1 和 s2 并排，连线是两个并排盒子之间的一条横线
    expect(after.width).toBeGreaterThan(0);
  });

  it('message 是人话，说了移了几个', async () => {
    const store = fixtureStore();
    // origin 挪到别处，保证三个都真的动了
    const r = expectOk(await call(store, { ids: THREE, layout: 'row', gap: 0, origin: { x: 500, y: 600 } }));

    expect(movesOf(r)).toHaveLength(3);
    expect(r.message).toContain('3');
    expect(r.message).toMatch(/排|移动|整理/);
  });

  it('patch 的 source 是 agent', async () => {
    const store = fixtureStore();
    expect(expectOk(await call(store, { ids: THREE, layout: 'row' })).patch!.source).toBe('agent');
  });

  it('只给一个元素 → 合法，但它已经在原地，所以零改动', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { ids: ['s1'], layout: 'row' }));
    expect(movesOf(r)).toHaveLength(0);
  });
});

/* ============================================================== 元数据 ==== */

describe('arrange_elements · 元数据', () => {
  it('名字、标题、描述都在', () => {
    expect(arrangeElementsTool.name).toBe('arrange_elements');
    expect(arrangeElementsTool.title.length).toBeGreaterThan(0);
    expect(arrangeElementsTool.description.length).toBeGreaterThan(20);
  });

  it('风险是 low，不需要二次确认（纯位置调整，一键撤销）', () => {
    expect(arrangeElementsTool.risk).toBe('low');
    expect(arrangeElementsTool.requiresConfirmation).toBe(false);
  });

  it('描述里说清「连线不能摆」', () => {
    expect(arrangeElementsTool.description).toContain('连线');
    expect(arrangeElementsTool.description).toMatch(/不能摆|排不了|不要列/);
  });

  it('描述里说清它是用来整理画布的', () => {
    expect(arrangeElementsTool.description).toMatch(/整理|摆放|排列/);
  });

  it('layout 是必填，ids 是可选的', () => {
    const params = arrangeElementsTool.parameters;
    expect(params.required).toEqual(['layout']);
    expect(params.properties.layout!.enum).toEqual(['row', 'column', 'grid']);
    expect(params.properties.ids!.description).toBeTruthy();
  });
});
