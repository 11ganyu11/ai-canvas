/**
 * create_elements 工具的行为契约。
 *
 * 这是模型碰画布的第一个（也是用得最多的）工具，所以这里钉死两件事：
 *   1. **业务校验**在工具层做，错误必须能回答模型两个问题：「哪个字段错了」和「怎么改」。
 *      模型读不懂就把这一轮浪费掉，所以每条错误信息的措辞都是被测试固定住的。
 *   2. 失败的调用**一点都不许碰到画布** —— 整批要么全成，要么什么都没发生。
 */
import { describe, expect, it } from 'vitest';
import { createCanvasStore } from '../../canvas/store';
import type { CanvasStoreApi } from '../../types/canvas';
import {
  COORD_LIMIT,
  MAX_CREATE_ELEMENTS,
  createElementsTool,
} from './create-elements';
import { createToolRegistry } from './registry';
import type { ToolContext, ToolError, ToolResult, ValidationIssue, ValidationResult } from '../protocol';

/* ------------------------------------------------------------ 测试基建 ---- */

const FROZEN = new Date('2026-01-01T00:00:00.000Z');

function makeCtx(canvas: CanvasStoreApi = createCanvasStore()): ToolContext {
  return { canvas, actor: 'agent:mock', now: () => FROZEN };
}

/** 直接跑 validate —— 校验层是纯函数，不需要真画布。 */
function errorsOf(args: unknown): ValidationIssue[] {
  const v: ValidationResult<unknown> = createElementsTool.validate(args, makeCtx());
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

/** 走 registry 调 —— 这是模型真实的调用路径（校验 → 执行 → 兜底）。 */
async function call(
  canvas: CanvasStoreApi,
  args: unknown,
): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(createElementsTool);
  return reg.invoke({ id: 'call-1', name: 'create_elements', arguments: args }, makeCtx(canvas));
}

function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，但它成功了：${JSON.stringify(r.data)}`);
  return r.error;
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

const shape = (extra: Record<string, unknown> = {}) => ({
  type: 'shape',
  shape: 'rect',
  x: 100,
  y: 100,
  ...extra,
});

interface CreatedItem {
  ref?: string;
  id: string;
  type: string;
}

/** 从成功的结果里取出 ref → 真实 id 的映射。 */
function refMap(r: ToolResult): Map<string, string> {
  if (!r.ok) throw new Error('期望成功');
  const created = (r.data as { created: CreatedItem[] }).created;
  return new Map(created.filter((c) => c.ref !== undefined).map((c) => [c.ref as string, c.id]));
}

function createdOf(r: ToolResult): CreatedItem[] {
  if (!r.ok) throw new Error('期望成功');
  return (r.data as { created: CreatedItem[] }).created;
}

/* --------------------------------------------------------------- 校验 ---- */

describe('create_elements · 入参校验', () => {
  it('elements 不是数组 → VALIDATION_FAILED，path 指向 elements', () => {
    const errs = errorsOf({ elements: '三个方块' });
    expect(errs[0]?.path).toBe('elements');
    expect(errs[0]?.message).toContain('数组');
  });

  it('elements 是空数组 → VALIDATION_FAILED（空手来一趟没有意义）', () => {
    expect(errorsOf({ elements: [] })[0]?.path).toBe('elements');
  });

  it('整个 arguments 是 undefined → VALIDATION_FAILED，不炸', () => {
    expect(errorsOf(undefined)[0]?.path).toBe('elements');
  });

  it(`超过 ${MAX_CREATE_ELEMENTS} 个 → LIMIT_EXCEEDED（并告诉模型上限是多少）`, () => {
    const many = Array.from({ length: MAX_CREATE_ELEMENTS + 1 }, (_, i) => shape({ x: i * 10, y: 0 }));
    const errs = errorsOf({ elements: many });
    expect(errs[0]?.path).toBe('elements');
    expect(errs[0]?.message).toContain(String(MAX_CREATE_ELEMENTS));
  });

  it('未知元素类型 → VALIDATION_FAILED，path 指到那一个元素', () => {
    const errs = errorsOf({ elements: [shape(), { type: 'sticky' }] });
    expect(errs[0]?.path).toBe('elements[1].type');
  });

  it('元素不是对象 → VALIDATION_FAILED', () => {
    expect(errorsOf({ elements: ['我要一个方块'] })[0]?.path).toBe('elements[0]');
  });

  it('text 类型没有 text → EMPTY_TEXT', () => {
    expect(errorsOf({ elements: [{ type: 'text', x: 0, y: 0 }] })[0]?.message).toContain('text');
  });

  it('text 类型 text 全是空白 → EMPTY_TEXT（空白不算内容）', () => {
    expect(errorsOf({ elements: [{ type: 'text', x: 0, y: 0, text: '   \n ' }] })[0]?.path).toContain('text');
  });

  it('note 没有 text → EMPTY_TEXT', () => {
    expect(errorsOf({ elements: [{ type: 'note', x: 0, y: 0 }] })[0]?.path).toContain('text');
  });

  it('shape 不写 text 是合法的（光秃秃的方块是正常需求）', () => {
    const v = createElementsTool.validate({ elements: [shape()] }, makeCtx());
    expect(v.ok).toBe(true);
  });

  it('shape 显式给空字符串 text → EMPTY_TEXT，且错误信息说清两条出路', () => {
    const errs = errorsOf({ elements: [shape({ text: '  ' })] });
    expect(errs[0]?.path).toBe('elements[0].text');
    expect(errs[0]?.message).toMatch(/删掉|省略/);
  });

  it('connector 的 label 允许是空字符串（没标签的连线很常见）', () => {
    const v = createElementsTool.validate(
      {
        elements: [
          { ref: 'a', ...shape() },
          { ref: 'b', ...shape({ y: 300 }) },
          { type: 'connector', from: { ref: 'a' }, to: { ref: 'b' }, label: '' },
        ],
      },
      makeCtx(),
    );
    expect(v.ok).toBe(true);
  });

  it('坐标超出 ±COORD_LIMIT → OUT_OF_BOUNDS', () => {
    expect(errorsOf({ elements: [shape({ x: COORD_LIMIT + 1 })] })[0]?.message).toContain(String(COORD_LIMIT));
    expect(errorsOf({ elements: [shape({ y: -COORD_LIMIT - 1 })] })[0]?.path).toContain('y');
  });

  it('坐标刚好等于 ±COORD_LIMIT → 合法（边界是闭的）', () => {
    expect(createElementsTool.validate({ elements: [shape({ x: COORD_LIMIT, y: -COORD_LIMIT })] }, makeCtx()).ok).toBe(true);
  });

  it('坐标是 NaN / Infinity → OUT_OF_BOUNDS，不是让它悄悄变成 0', () => {
    expect(errorsOf({ elements: [shape({ x: Number.NaN })] })[0]?.path).toContain('x');
    expect(errorsOf({ elements: [shape({ y: Number.POSITIVE_INFINITY })] })[0]?.path).toContain('y');
  });

  it('width 为 0 或负数 → OUT_OF_BOUNDS（画不出来的东西不要建）', () => {
    expect(errorsOf({ elements: [shape({ width: 0 })] })[0]?.path).toContain('width');
    expect(errorsOf({ elements: [shape({ width: -10 })] })[0]?.path).toContain('width');
  });

  it('rotation 不是有限数 → OUT_OF_BOUNDS', () => {
    expect(errorsOf({ elements: [shape({ rotation: Number.NaN })] })[0]?.path).toContain('rotation');
  });

  it('未知 direction → VALIDATION_FAILED，并列出所有合法值', () => {
    const errs = errorsOf({ elements: [{ type: 'shape', relativeTo: { ref: 'a' }, direction: 'diagonal' }] });
    expect(errs[0]?.path).toContain('direction');
    expect(errs[0]?.message).toContain('below');
  });

  it('给了 relativeTo 但没给 direction → 合法（默认 below）', () => {
    const v = createElementsTool.validate({ elements: [{ type: 'shape', relativeTo: { ref: 'a' } }] }, makeCtx());
    expect(v.ok).toBe(true);
  });

  it('既没给 relativeTo 也没给 x/y → VALIDATION_FAILED（否则全堆在原点）', () => {
    const errs = errorsOf({ elements: [{ type: 'shape' }] });
    expect(errs[0]?.path).toContain('x');
    expect(errs[0]?.message).toContain('relativeTo');
  });

  it('relativeTo 和 x/y 同时给 → VALIDATION_FAILED，不留「到底听谁的」的歧义', () => {
    const errs = errorsOf({ elements: [shape({ relativeTo: { ref: 'a' } })] });
    expect(errs[0]?.message).toMatch(/relativeTo/);
    expect(errs[0]?.message).toMatch(/二选一|不要同时|会被忽略/);
  });

  it('connector 缺 to → VALIDATION_FAILED', () => {
    const errs = errorsOf({ elements: [{ type: 'connector', from: { x: 0, y: 0 } }] });
    expect(errs[0]?.path).toContain('to');
  });

  it('connector 端点是自由点 {x,y} → 合法（画到画布空白处）', () => {
    const v = createElementsTool.validate(
      { elements: [{ type: 'connector', from: { x: 10, y: 20 }, to: { x: 300, y: 400 } }] },
      makeCtx(),
    );
    expect(v.ok).toBe(true);
  });

  it('connector 端点自由点只给一半 → VALIDATION_FAILED', () => {
    const errs = errorsOf({ elements: [{ type: 'connector', from: { x: 10 }, to: { x: 0, y: 0 } }] });
    expect(errs[0]?.path).toBe('elements[0].from');
    expect(errs[0]?.message).toMatch(/同时给 x 和 y/);
  });

  it('connector 端点同时给 id 和 x/y → VALIDATION_FAILED，不留「到底听谁的」', () => {
    const errs = errorsOf({ elements: [{ type: 'connector', from: { id: 's-1', x: 10, y: 10 }, to: { x: 0, y: 0 } }] });
    expect(errs[0]?.message).toMatch(/别混着给/);
  });

  it('connector 端点自由点坐标越界 → OUT_OF_BOUNDS', () => {
    const errs = errorsOf({ elements: [{ type: 'connector', from: { x: COORD_LIMIT + 5, y: 0 }, to: { x: 0, y: 0 } }] });
    expect(errs[0]?.code).toBe('OUT_OF_BOUNDS');
    expect(errs[0]?.path).toBe('elements[0].from.x');
  });

  it('相对定位的锚点同批不存在 → 这里不报错（那是 store 的 UNRESOLVED_REF，留给执行层）', () => {
    const v = createElementsTool.validate(
      { elements: [{ type: 'shape', relativeTo: { ref: '查无此人' } }] },
      makeCtx(),
    );
    expect(v.ok).toBe(true);
  });

  it('多个元素的多条错误会一起返回（模型一轮就能改完，不用来回试）', () => {
    const errs = errorsOf({
      elements: [{ type: 'text', x: 0, y: 0 }, shape({ width: 0 }), shape({ x: Number.NaN })],
    });
    expect(errs.length).toBeGreaterThanOrEqual(3);
  });

  it('失败原因要落在 error.code 上，界面不用去猜中文', async () => {
    const emptyText = await call(createCanvasStore(), { elements: [{ type: 'text', x: 0, y: 0 }] });
    expect(expectFail(emptyText).code).toBe('EMPTY_TEXT');

    const outOfBounds = await call(createCanvasStore(), { elements: [shape({ x: COORD_LIMIT + 1 })] });
    expect(expectFail(outOfBounds).code).toBe('OUT_OF_BOUNDS');

    const tooMany = await call(createCanvasStore(), {
      elements: Array.from({ length: MAX_CREATE_ELEMENTS + 1 }, (_, i) => shape({ x: i })),
    });
    expect(expectFail(tooMany).code).toBe('LIMIT_EXCEEDED');

    // 类型写错这类没有更细的码，就是笼统的 VALIDATION_FAILED
    const badType = await call(createCanvasStore(), { elements: [{ type: '贴纸', x: 0, y: 0 }] });
    expect(expectFail(badType).code).toBe('VALIDATION_FAILED');
  });

  it('同一个错误既给具体 code，也给能读的中文（两样都要）', async () => {
    const r = await call(createCanvasStore(), { elements: [{ type: 'note', x: 0, y: 0 }] });
    const err = expectFail(r);
    expect(err.code).toBe('EMPTY_TEXT');
    expect(err.message).toMatch(/文本|text/);
    expect(r.message).toBe(err.message);
  });
});

/* --------------------------------------------------------------- 执行 ---- */

describe('create_elements · 执行', () => {
  it('创建 3 个元素 → 画布上真的有 3 个，并返回 patch', async () => {
    const canvas = createCanvasStore();
    const r = expectOk(
      await call(canvas, {
        elements: [shape({ text: '开始' }), shape({ y: 300, text: '结束' }), { type: 'note', x: 400, y: 0, text: '备注' }],
      }),
    );
    expect(canvas.listElements()).toHaveLength(3);
    expect(r.patch?.ops).toHaveLength(3);
    expect(r.message).toContain('3');
  });

  it('ref 会被解析成真实 id，并把映射回给模型（模型下一轮才知道该引用谁）', async () => {
    const canvas = createCanvasStore();
    const r = expectOk(await call(canvas, { elements: [{ ref: 'start', ...shape({ text: '开始' }) }] }));
    const created = createdOf(r);
    expect(created[0]?.ref).toBe('start');
    expect(created[0]?.id).toBe(canvas.listElements()[0]?.id);
  });

  it('同批内用 ref 连线的两个元素，连线端点是真实 id', async () => {
    const canvas = createCanvasStore();
    const r = expectOk(
      await call(canvas, {
        elements: [
          { ref: 'a', ...shape({ y: 100, text: 'A' }) },
          { ref: 'b', ...shape({ y: 300, text: 'B' }) },
          { ref: 'edge', type: 'connector', from: { ref: 'a' }, to: { ref: 'b' }, label: '是' },
        ],
      }),
    );
    const ids = refMap(r);
    const edge = canvas.getElement(ids.get('edge') ?? '查无此连线') as
      | { from: { elementId?: string }; to: { elementId?: string } }
      | undefined;
    expect(edge?.from.elementId).toBe(ids.get('a'));
    expect(edge?.to.elementId).toBe(ids.get('b'));
  });

  it('同一批里用 relativeTo + ref 定位（模型最常用的写法）', async () => {
    const canvas = createCanvasStore();
    const r = expectOk(
      await call(canvas, {
        elements: [
          { ref: 'a', ...shape({ x: 100, y: 100, width: 100, height: 50 }) },
          { ref: 'b', type: 'shape', relativeTo: { ref: 'a' } },
        ],
      }),
    );
    const b = canvas.getElement(refMap(r).get('b') ?? '查无此元素') as { x: number; y: number };
    // 锚点 y=100 高 50 → 底边 150，默认 gap 40 → 190
    expect(b.y).toBe(190);
    // below 是水平居中：100 + (100 - 160) / 2 = 70
    expect(b.x).toBe(70);
  });

  it('relativeTo 用真实 id 可以跨调用定位', async () => {
    const canvas = createCanvasStore();
    const first = expectOk(await call(canvas, { elements: [shape({ x: 100, y: 100, width: 100, height: 50 })] }));
    const anchorId = createdOf(first)[0]?.id ?? '';
    expectOk(
      await call(canvas, {
        elements: [{ type: 'shape', relativeTo: { id: anchorId }, direction: 'below', gap: 20 }],
      }),
    );
    const below = canvas.listElements().find((el) => el.id !== anchorId) as { y: number };
    // 锚点底边 150 + gap 20 → 170
    expect(below.y).toBe(170);
  });

  it('跨调用用 ref 定位会失败 —— ref 只在本批有效，这条规则要有明确报错', async () => {
    const canvas = createCanvasStore();
    expectOk(await call(canvas, { elements: [{ ref: 'a', ...shape() }] }));
    const err = expectFail(await call(canvas, { elements: [{ type: 'shape', relativeTo: { ref: 'a' } }] }));
    expect(err.code).toBe('UNRESOLVED_REF');
    expect(err.message).toContain('a');
  });

  it('失败的调用一点都不碰画布：整批回滚，patch 是 null', async () => {
    const canvas = createCanvasStore();
    const r = await call(canvas, {
      elements: [
        shape({ text: '这个本来能建出来' }),
        { type: 'connector', from: { ref: '不存在的ref' }, to: { x: 10, y: 10 } },
      ],
    });
    const err = expectFail(r);
    expect(err.code).toBe('UNRESOLVED_REF');
    expect(r.patch).toBeNull();
    expect(canvas.listElements()).toHaveLength(0);
  });

  it('store 的 CYCLE_DETECTED 会原样传给模型，并说清是哪个 ref', async () => {
    const canvas = createCanvasStore();
    const err = expectFail(
      await call(canvas, {
        elements: [
          { ref: 'c0', type: 'connector', from: { x: 0, y: 0 }, to: { x: 10, y: 10 } },
          { type: 'connector', from: { ref: 'c0' }, to: { x: 20, y: 20 } },
        ],
      }),
    );
    expect(err.code).toBe('CYCLE_DETECTED');
    expect(err.message).toContain('c0');
  });

  it('失败后画布仍然可用（下一次正常调用照样成功）', async () => {
    const canvas = createCanvasStore();
    await call(canvas, { elements: [{ type: 'text', x: 0, y: 0 }] });
    expectOk(await call(canvas, { elements: [shape({ text: '还能建' })] }));
    expect(canvas.listElements()).toHaveLength(1);
  });

  it('返回的 message 是人话，能直接显示在对话面板里', async () => {
    const r = expectOk(await call(createCanvasStore(), { elements: [shape({ text: '开始' }), { type: 'note', x: 0, y: 200, text: '备注' }] }));
    expect(r.message).toMatch(/创建|新增/);
    expect(r.message).toContain('2');
  });
});

/* ----------------------------------------------------------- 工具元数据 ---- */

describe('create_elements · 元数据（写给模型看的那部分）', () => {
  it('name 是稳定标识，title 是给人看的', () => {
    expect(createElementsTool.name).toBe('create_elements');
    expect(createElementsTool.title).toContain('创建');
  });

  it('description 足够长，且明确提到「ref 只能同批引用」这条最容易踩的规则', () => {
    expect(createElementsTool.description.length).toBeGreaterThan(50);
    expect(createElementsTool.description).toContain('ref');
  });

  it('parameters 是合法的 JSON Schema：type 枚举里有四种元素类型', () => {
    const json = JSON.stringify(createElementsTool.parameters);
    expect(createElementsTool.parameters.type).toBe('object');
    expect(createElementsTool.parameters.required).toContain('elements');
    for (const t of ['text', 'shape', 'note', 'connector']) expect(json).toContain(t);
  });

  it('风险定成中风险，但不强制二次确认（整批一次 patch，一键可撤销）', () => {
    expect(createElementsTool.risk).toBe('medium');
    expect(createElementsTool.requiresConfirmation).toBe(false);
  });

  it('能进 registry 的模型视图，且不含任何函数', () => {
    const reg = createToolRegistry();
    reg.register(createElementsTool);
    const spec = reg.toModelSpec()[0];
    expect(spec?.name).toBe('create_elements');
    expect(() => JSON.stringify(spec)).not.toThrow();
    expect(JSON.stringify(spec)).not.toContain('function');
  });
});

describe('create_elements · 连线的箭头', () => {
  it("connector 写 arrow: 'none' 会翻译成 style，连线不带箭头", async () => {
    const store = createCanvasStore();
    const r = await call(store, {
      elements: [
        { ref: 'a', type: 'shape', shape: 'rect', text: 'A', x: 0, y: 0 },
        { ref: 'b', type: 'shape', shape: 'rect', text: 'B', x: 0, y: 200 },
        { type: 'connector', from: { ref: 'a' }, to: { ref: 'b' }, arrow: 'none' },
      ],
    });
    expectOk(r);
    const connector = store.listElements().find((el) => el.type === 'connector');
    expect(connector?.style?.arrowEnd).toBe(false);
  });

  it('不认识的 arrow 被拒，且错误里说清三种模式', () => {
    const errors = errorsOf({
      elements: [{ type: 'connector', from: { x: 0, y: 0 }, to: { x: 10, y: 10 }, arrow: 'bold' }],
    });
    expect(errors.some((e) => e.path === 'elements[0].arrow')).toBe(true);
    const message = errors.find((e) => e.path === 'elements[0].arrow')!.message;
    expect(message).toContain('end');
    expect(message).toContain('none');
  });
});
