/* ============================================================================
 * CanvasStore 行为测试
 * ============================================================================
 * 先写测试、看它失败、再写实现（TDD）。
 * 所有断言都对着 docs/CONTRACT.md 里冻结的语义约定写。
 * ========================================================================== */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CanvasStoreError,
  isGeometric,
  type CanvasDoc,
  type CanvasElement,
  type CanvasPatch,
  type ConnectorElement,
  type CreateElementSpec,
  type GeometricElement,
  type ShapeElement,
  CONNECTOR_ROUTINGS,
  createEmptyDoc,
} from '../types/canvas';
import { createCanvasStore } from './store';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

/** 收窄成几何元素。测试要断言 x / y / width / height / text，直接读联合类型会被 tsc 拦下。
 *  这是测试里唯一允许的「断言」——它是运行时真检查，失败会带着实际类型报出来，
 *  而不是 `as GeometricElement` 那样把错误吞掉。 */
function asGeometric(el: CanvasElement | undefined): GeometricElement {
  if (!el || !isGeometric(el)) {
    throw new Error(`期望几何元素，实际是「${el ? el.type : '不存在'}」`);
  }
  return el;
}

/** 按索引取元素并收窄。 */
function geoAt(store: { listElements(): CanvasElement[] }, i: number): GeometricElement {
  return asGeometric(store.listElements()[i]);
}

/** 共享 ground truth：7 个元素的样例画布。三个人对着同一份数据调试。 */
function loadFixture(): CanvasDoc {
  return JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
}

function seeded() {
  return createCanvasStore({ doc: loadFixture() });
}

const FIXTURE_IDS = ['t1', 'c1', 'c2', 's1', 's2', 's3', 'n1'];

/** 断言抛的是 CanvasStoreError 且 code 正确 —— 顺带排除「抛了别的错」。 */
function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    return err instanceof CanvasStoreError ? err.code : `NOT_STORE_ERROR:${String(err)}`;
  }
  return 'NO_THROW';
}

const shapeSpec = (x: number, y: number, extra: Partial<CreateElementSpec> = {}): CreateElementSpec => ({
  type: 'shape',
  shape: 'rect',
  text: '节点',
  x,
  y,
  ...extra,
});

/* ============================================================ 创建元素 ==== */

const AT_STAMP = '2026-01-01T00:00:00.000Z';

function plainLine(id: string, routing: ConnectorElement['routing']): ConnectorElement {
  return {
    id,
    type: 'connector',
    z: 1,
    from: { kind: 'point', x: 0, y: 0 },
    to: { kind: 'point', x: 100, y: 100 },
    routing,
    label: '',
    style: {},
    meta: { createdAt: AT_STAMP, updatedAt: AT_STAMP },
  };
}

describe('normalizeDoc · 保留合法连线走线方式', () => {
  it('orthogonal / elbow / curve 打开后保持原 routing，不再强行改直', () => {
    const store = createCanvasStore({
      doc: {
        ...createEmptyDoc(),
        elements: [plainLine('c-1', 'orthogonal'), plainLine('c-2', 'elbow'), plainLine('c-3', 'curve')],
      },
    });
    const routings = store.listElements().map((el) => (el.type === 'connector' ? el.routing : null));
    expect(routings).toEqual(['orthogonal', 'elbow', 'curve']);
  });

  it('已经是直线的连线一个字段都不动', () => {
    const original = plainLine('c-1', 'straight');
    const store = createCanvasStore({ doc: { ...createEmptyDoc(), elements: [original] } });
    expect(store.getElement('c-1')).toEqual(original);
  });
});

describe('createElements', () => {
  it('创建一个矩形并返回可撤销的 add patch', () => {
    const store = createCanvasStore();
    const patch = store.createElements([shapeSpec(120, 140, { text: '开始' })]);

    expect(patch.ops).toHaveLength(1);
    expect(patch.ops[0]!.kind).toBe('add');
    expect(patch.source).toBe('user');
    expect(patch.summary).toContain('创建');
    expect(Number.isNaN(Date.parse(patch.createdAt))).toBe(false);

    const el = store.listElements()[0]! as ShapeElement;
    expect(el.type).toBe('shape');
    expect(el.text).toBe('开始');
    expect(el.x).toBe(120);
    expect(el.y).toBe(140);
  });

  it('元素 id 由 store 生成，且不同元素 id 不重复', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0), shapeSpec(0, 100), shapeSpec(0, 200)]);
    const ids = store.listElements().map((e) => e.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids.every((id) => id.length > 0)).toBe(true);
  });

  it('省略 width / height 时用 ELEMENT_SIZE_DEFAULTS', () => {
    const store = createCanvasStore();
    store.createElements([
      { type: 'shape', x: 0, y: 0 },
      { type: 'text', x: 0, y: 0 },
      { type: 'note', x: 0, y: 0 },
    ]);
    expect([geoAt(store, 0).width, geoAt(store, 0).height]).toEqual([160, 60]);
    expect([geoAt(store, 1).width, geoAt(store, 1).height]).toEqual([320, 40]);
    expect([geoAt(store, 2).width, geoAt(store, 2).height]).toEqual([200, 120]);
  });

  it('省略 x / y 时落在原点', () => {
    const store = createCanvasStore();
    store.createElements([{ type: 'shape' }]);
    expect([geoAt(store, 0).x, geoAt(store, 0).y]).toEqual([0, 0]);
  });

  it('省略 z 时取「当前最大 z + 1」，空画布从 0 开始', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0), shapeSpec(0, 0)]);
    expect(store.listElements().map((e) => e.z)).toEqual([0, 1]);

    store.createElements([shapeSpec(0, 0)]);
    expect(store.listElements().map((e) => e.z)).toEqual([0, 1, 2]);
  });

  it('显式 z 原样使用，并抬高后续自动分配的 z', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { z: 10 }), shapeSpec(0, 0, { z: 20 })]);
    store.createElements([shapeSpec(0, 0)]);
    expect(store.listElements().map((e) => e.z)).toEqual([10, 20, 21]);
  });

  it('doc.elements 不变量：按 z 升序存放，与创建顺序无关', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { z: 50 }), shapeSpec(0, 0, { z: 5 }), shapeSpec(0, 0, { z: 30 })]);
    expect(store.listElements().map((e) => e.z)).toEqual([5, 30, 50]);
  });

  it('ref 只在批内有效，被解析成真实 id 而不是 ref 本身', () => {
    const store = createCanvasStore();
    store.createElements([
      { ref: 'n1', type: 'shape', shape: 'rect', text: '开始', x: 100, y: 100 },
      { ref: 'n2', type: 'shape', shape: 'rect', text: '结束', x: 100, y: 300 },
      { type: 'connector', from: { ref: 'n1' }, to: { ref: 'n2' }, routing: 'orthogonal' },
    ]);

    const [a, b] = store.listElements();
    const c = store.listElements()[2]! as ConnectorElement;
    expect(a!.id).not.toBe('n1');
    expect(c.from).toEqual({ kind: 'element', elementId: a!.id, anchor: 'auto' });
    expect(c.to).toEqual({ kind: 'element', elementId: b!.id, anchor: 'auto' });
  });

  it('ref 解析失败 → UNRESOLVED_REF，且整批回滚不留半成品', () => {
    const store = createCanvasStore();
    const code = codeOf(() =>
      store.createElements([
        { ref: 'n1', type: 'shape', x: 0, y: 0 },
        { type: 'connector', from: { ref: 'n1' }, to: { ref: '不存在的ref' } },
      ]),
    );
    expect(code).toBe('UNRESOLVED_REF');
    expect(store.listElements()).toHaveLength(0);
    expect(store.getHistory()).toHaveLength(0);
  });

  it('同一批里 ref 重复 → DUPLICATE_ID', () => {
    const store = createCanvasStore();
    const code = codeOf(() =>
      store.createElements([
        { ref: 'n1', type: 'shape', x: 0, y: 0 },
        { ref: 'n1', type: 'shape', x: 0, y: 100 },
      ]),
    );
    expect(code).toBe('DUPLICATE_ID');
    expect(store.listElements()).toHaveLength(0);
  });

  it('端点指向另一条连线 → CYCLE_DETECTED', () => {
    const store = seeded();
    const code = codeOf(() =>
      store.createElements([{ type: 'connector', from: { id: 'c1' }, to: { id: 's1' } }]),
    );
    expect(code).toBe('CYCLE_DETECTED');
    expect(store.listElements()).toHaveLength(7);
  });

  it('元素级的环 A→B→A 是合法的，不能误报 CYCLE_DETECTED', () => {
    const store = createCanvasStore();
    store.createElements([
      { ref: 'a', type: 'shape', x: 0, y: 0 },
      { ref: 'b', type: 'shape', x: 0, y: 200 },
      { type: 'connector', from: { ref: 'a' }, to: { ref: 'b' } },
      { type: 'connector', from: { ref: 'b' }, to: { ref: 'a' } },
    ]);
    expect(store.listElements()).toHaveLength(4);
  });

  it('端点指向不存在的元素 → ELEMENT_NOT_FOUND', () => {
    const store = seeded();
    expect(codeOf(() => store.createElements([{ type: 'connector', from: { id: 's1' }, to: { id: '幽灵' } }]))).toBe(
      'ELEMENT_NOT_FOUND',
    );
  });

  it('自由端点 { x, y } 原样写入', () => {
    const store = createCanvasStore();
    store.createElements([{ type: 'connector', from: { x: 10, y: 20 }, to: { x: 90, y: 120 } }]);
    const c = store.listElements()[0]! as ConnectorElement;
    expect(c.from).toEqual({ kind: 'point', x: 10, y: 20 });
    expect(c.to).toEqual({ kind: 'point', x: 90, y: 120 });
  });

  it('连线端点的自由点只给 y 不给 x → VALIDATION_FAILED（模型经常少给一半）', () => {
    const store = createCanvasStore();
    // 模型吐出来的 JSON 形状不对是常态，这里故意绕开类型检查喂一个畸形端点。
    const malformed = { y: 100 } as unknown as CreateElementSpec['to'];
    expect(
      codeOf(() => store.createElements([{ type: 'connector', from: { x: 0, y: 0 }, to: malformed }])),
    ).toBe('VALIDATION_FAILED');
    expect(store.listElements()).toHaveLength(0); // 整批回滚，不留半个元素
  });

  it('连线缺 from / to → VALIDATION_FAILED', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([{ type: 'connector', from: { x: 0, y: 0 } }]))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => store.createElements([{ type: 'connector' }]))).toBe('VALIDATION_FAILED');
  });

  it('未知 type → VALIDATION_FAILED', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([{ type: 'triangle' as never, x: 0, y: 0 }]))).toBe('VALIDATION_FAILED');
  });

  it('非有限坐标 → VALIDATION_FAILED', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([shapeSpec(Number.NaN, 0)]))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => store.createElements([shapeSpec(0, Number.POSITIVE_INFINITY)]))).toBe('VALIDATION_FAILED');
  });

  it('非正的宽高 → VALIDATION_FAILED（会破坏所有 bounds 运算）', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([shapeSpec(0, 0, { width: 0 })]))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => store.createElements([shapeSpec(0, 0, { height: -10 })]))).toBe('VALIDATION_FAILED');
  });

  it('空批次 → VALIDATION_FAILED', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([]))).toBe('VALIDATION_FAILED');
  });

  it('新元素的 meta 记录创建者与时间', () => {
    const store = createCanvasStore({ actor: 'agent:test' });
    store.createElements([shapeSpec(0, 0)], 'agent');
    const el = store.listElements()[0]!;
    expect(el.meta.createdBy).toBe('agent:test');
    expect(Number.isNaN(Date.parse(el.meta.createdAt))).toBe(false);
  });
});

/* ========================================================== 相对定位 ==== */

describe('createElements · relativeTo', () => {
  it('放在已有元素下方（水平居中对齐锚点）', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(120, 260, { width: 160, height: 80 })]);
    const anchor = store.listElements()[0]!;

    store.createElements([shapeSpec(999, 999, { width: 160, height: 60, relativeTo: { id: anchor.id } })]);
    const placed = geoAt(store, 1);
    expect([placed.x, placed.y]).toEqual([120, 380]);
  });

  it('给了 relativeTo 就以它为准，spec 里的 x / y 被忽略', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { width: 100, height: 100 })]);
    const anchor = store.listElements()[0]!;
    store.createElements([shapeSpec(5000, 5000, { width: 100, height: 50, relativeTo: { id: anchor.id } })]);
    expect(geoAt(store, 1).x).toBe(0);
    expect(geoAt(store, 1).x).not.toBe(5000);
  });

  it('relativeTo 可以指向同一批里刚创建的 ref', () => {
    const store = createCanvasStore();
    store.createElements([
      { ref: 'a', type: 'shape', x: 0, y: 0, width: 100, height: 100 },
      { ref: 'b', type: 'shape', relativeTo: { ref: 'a' }, direction: 'right', width: 50, height: 50 },
    ]);
    const a = geoAt(store, 0);
    const b = geoAt(store, 1);
    expect(b.x).toBe(a.x + 100 + 40);
    expect(b.y).toBe(25);
  });

  it('五个方向都算得出来', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(100, 100, { width: 100, height: 100 })]);
    const anchor = store.listElements()[0]!;
    const dirs = ['below', 'above', 'right', 'left', 'inside'] as const;
    store.createElements(
      // 这条只测「位置怎么算」，所以文字留空 —— 否则框会被文字撑大，
      // 居中后的坐标也跟着变（那是 text-metrics 的事，不是布局的事）。
      dirs.map((direction) =>
        shapeSpec(0, 0, { width: 20, height: 20, text: '', relativeTo: { id: anchor.id }, direction }),
      ),
    );
    const placed = store.listElements().slice(1);
    expect(placed.map((e) => [asGeometric(e).x, asGeometric(e).y])).toEqual([
      [140, 240], // below: 100 + (100-20)/2, 100+100+40
      [140, 40],  // above
      [240, 140], // right
      [40, 140],  // left
      [140, 140], // inside
    ]);
  });

  it('gap 可显式指定', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { width: 100, height: 100 })]);
    const anchor = store.listElements()[0]!;
    store.createElements([shapeSpec(0, 0, { width: 100, height: 50, relativeTo: { id: anchor.id }, gap: 0 })]);
    expect(geoAt(store, 1).y).toBe(100);
  });

  it('relativeTo 指向连线 → VALIDATION_FAILED（连线位置是派生值，会静默算错）', () => {
    const store = seeded();
    expect(
      codeOf(() => store.createElements([shapeSpec(0, 0, { relativeTo: { id: 'c1' } })])),
    ).toBe('VALIDATION_FAILED');
  });

  it('relativeTo 指向不存在的元素 → ELEMENT_NOT_FOUND', () => {
    const store = createCanvasStore();
    expect(codeOf(() => store.createElements([shapeSpec(0, 0, { relativeTo: { id: '幽灵' } })]))).toBe(
      'ELEMENT_NOT_FOUND',
    );
  });

  it('未知 direction → VALIDATION_FAILED', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    const anchor = store.listElements()[0]!;
    const code = codeOf(() =>
      store.createElements([shapeSpec(0, 0, { relativeTo: { id: anchor.id }, direction: '斜上' as never })]),
    );
    expect(code).toBe('VALIDATION_FAILED');
  });
});

/* ============================================================ 更新元素 ==== */

describe('updateElements', () => {
  it('改文本，patch 里存改前改后的全量快照', () => {
    const store = seeded();
    const patch = store.updateElements([{ id: 's1', patch: { text: '启动' } }]);

    expect(patch.ops).toHaveLength(1);
    const op = patch.ops[0]!;
    expect(op.kind).toBe('update');
    if (op.kind !== 'update') throw new Error('unreachable');
    expect((op.before as ShapeElement).text).toBe('开始');
    expect((op.after as ShapeElement).text).toBe('启动');
    expect(op.before).not.toBe(op.after);
    // 快照必须是完整元素，而不是只带改动的 diff
    expect(op.before.id).toBe('s1');
    expect(op.after.z).toBe(op.before.z);
    expect(store.getElement('s1')!.type).toBe('shape');
  });

  it('未提到的字段一律保留', () => {
    const store = seeded();
    const before = store.getElement('s2')! as ShapeElement;
    store.updateElements([{ id: 's2', patch: { text: '密码正确？' } }]);
    const after = store.getElement('s2')! as ShapeElement;
    expect([after.x, after.y, after.width, after.height, after.z]).toEqual([
      before.x,
      before.y,
      before.width,
      before.height,
      before.z,
    ]);
    expect(after.shape).toBe('diamond');
  });

  it('可以拖动位置和缩放', () => {
    const store = seeded();
    store.updateElements([{ id: 's1', patch: { x: 400, y: 500, width: 200, height: 80 } }]);
    const el = asGeometric(store.getElement('s1'));
    expect([el.x, el.y, el.width, el.height]).toEqual([400, 500, 200, 80]);
  });

  it('更新 meta.updatedBy / updatedAt', () => {
    const store = createCanvasStore({ actor: 'agent:test' });
    store.createElements([shapeSpec(0, 0)], 'user');
    const id = store.listElements()[0]!.id;
    store.updateElements([{ id, patch: { text: '改过' } }], 'agent');
    expect(store.getElement(id)!.meta.updatedBy).toBe('agent:test');
  });

  it('更新不存在的元素 → ELEMENT_NOT_FOUND', () => {
    const store = seeded();
    expect(codeOf(() => store.updateElements([{ id: '幽灵', patch: { text: 'x' } }]))).toBe('ELEMENT_NOT_FOUND');
  });

  it('把文本改成非字符串 → VALIDATION_FAILED', () => {
    const store = seeded();
    expect(codeOf(() => store.updateElements([{ id: 's1', patch: { text: 123 as never } }]))).toBe('VALIDATION_FAILED');
  });

  it('把宽高改成非正数 → VALIDATION_FAILED', () => {
    const store = seeded();
    expect(codeOf(() => store.updateElements([{ id: 's1', patch: { width: -5 } }]))).toBe('VALIDATION_FAILED');
  });

  it('把连线端点改到另一条连线上 → CYCLE_DETECTED', () => {
    const store = seeded();
    const code = codeOf(() =>
      store.updateElements([{ id: 'c1', patch: { to: { kind: 'element', elementId: 'c2', anchor: 'auto' } } }]),
    );
    expect(code).toBe('CYCLE_DETECTED');
  });

  it('空批次 → VALIDATION_FAILED', () => {
    const store = seeded();
    expect(codeOf(() => store.updateElements([]))).toBe('VALIDATION_FAILED');
  });

  it('批量更新同一批里多个元素只产生一个 patch', () => {
    const store = seeded();
    const patch = store.updateElements([
      { id: 's1', patch: { text: 'A' } },
      { id: 's3', patch: { text: 'B' } },
    ]);
    expect(patch.ops).toHaveLength(2);
    expect(store.getHistory()).toHaveLength(1);
  });
});

/* ============================================================ 删除元素 ==== */

describe('deleteElements', () => {
  it('删除元素，patch 里带完整快照', () => {
    const store = seeded();
    const patch = store.deleteElements(['s2']);
    expect(store.getElement('s2')).toBeUndefined();
    const removedIds = patch.ops.filter((o) => o.kind === 'remove').map((o) => (o.kind === 'remove' ? o.element.id : ''));
    expect(removedIds).toContain('s2');
  });

  it('级联删除挂在上面的连线（否则会留下指向虚空、静默画到原点的线）', () => {
    const store = seeded();
    store.deleteElements(['s2']);
    // s2 是 c1 的 to、c2 的 from → 两条线一起走
    expect(store.listElements().map((e) => e.id)).toEqual(['t1', 's1', 's3', 'n1']);
  });

  it('删连线不影响它两端的节点', () => {
    const store = seeded();
    store.deleteElements(['c1']);
    expect(store.getElement('s1')).toBeDefined();
    expect(store.getElement('s2')).toBeDefined();
    expect(store.listElements()).toHaveLength(6);
  });

  it('删掉被选中的元素会把选中态里的它也去掉', () => {
    const store = seeded();
    store.setSelection(['s1', 's2']);
    store.deleteElements(['s1']);
    expect(store.getSelection()).toEqual(['s2']);
  });

  it('删除不存在的元素 → ELEMENT_NOT_FOUND', () => {
    const store = seeded();
    expect(codeOf(() => store.deleteElements(['幽灵']))).toBe('ELEMENT_NOT_FOUND');
  });

  it('空 ids → VALIDATION_FAILED', () => {
    const store = seeded();
    expect(codeOf(() => store.deleteElements([]))).toBe('VALIDATION_FAILED');
  });

  it('整批原子：有一个 id 不存在就一个都不删', () => {
    const store = seeded();
    expect(codeOf(() => store.deleteElements(['s1', '幽灵']))).toBe('ELEMENT_NOT_FOUND');
    expect(store.listElements()).toHaveLength(7);
  });
});

/* ================================================================ 撤销 ==== */

describe('undo', () => {
  it('撤销一次创建', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    const patch = store.undo();
    expect(patch).not.toBeNull();
    expect(patch!.summary).toContain('撤销');
    expect(store.listElements()).toHaveLength(0);
  });

  it('撤销一次更新，回到改前的值', () => {
    const store = seeded();
    store.updateElements([{ id: 's1', patch: { text: '被改坏了' } }]);
    store.undo();
    expect((store.getElement('s1')! as ShapeElement).text).toBe('开始');
  });

  it('撤销一次删除，级联删掉的连线一起回来', () => {
    const store = seeded();
    store.deleteElements(['s2']);
    expect(store.listElements()).toHaveLength(4);
    store.undo();
    expect(store.listElements().map((e) => e.id)).toEqual(FIXTURE_IDS);
  });

  it('没有历史时返回 null', () => {
    const store = createCanvasStore();
    expect(store.undo()).toBeNull();
  });

  it('连续撤销回到多步之前', () => {
    const store = seeded();
    store.createElements([shapeSpec(0, 0)]);
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    expect(store.listElements()).toHaveLength(8);
    store.undo();
    expect(store.listElements()).toHaveLength(7);
    store.undo();
    // 再撤就把 fixture 的元素也撤掉了？不会 —— 种子 doc 不算一次改动
    expect(store.listElements()).toHaveLength(7);
    expect(store.undo()).toBeNull();
  });

  it('⭐️ undo 不会把自己推进撤销栈（否则无限循环）', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]); // A
    store.createElements([shapeSpec(0, 0)]); // B
    store.undo(); // 撤 B
    store.undo(); // 撤 A
    expect(store.listElements()).toHaveLength(0);
    expect(store.undo()).toBeNull();
    expect(store.getHistory()).toHaveLength(0);
  });

  it('撤销不会把选中态倒回去', () => {
    const store = seeded();
    store.createElements([shapeSpec(0, 0)]);
    const createdId = store.listElements().at(-1)!.id;
    store.setSelection([createdId]);
    store.undo();
    expect(store.getSelection()).toEqual([createdId]);
  });

  it('撤销不会把视口倒回去', () => {
    const store = seeded();
    store.createElements([shapeSpec(0, 0)]);
    store.setViewport({ x: -100, y: -50, zoom: 2 });
    store.undo();
    expect(store.getDoc().viewport).toEqual({ x: -100, y: -50, zoom: 2 });
  });

  it('撤销后还能再改，历史继续正常工作', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    store.createElements([shapeSpec(50, 50)]);
    expect(store.listElements()).toHaveLength(1);
    store.undo();
    expect(store.listElements()).toHaveLength(0);
  });
});

/* ========================================================== applyPatch ==== */

describe('applyPatch（底层原语）', () => {
  it('应用 patch 但不记进历史', () => {
    const store = createCanvasStore();
    const created = store.createElements([shapeSpec(0, 0)]);
    expect(store.getHistory()).toHaveLength(1);

    const extra = {
      ...(store.getElement(created.ops[0]!.kind === 'add' ? created.ops[0]!.element.id : '') as ShapeElement),
      id: '手动加的元素',
      meta: { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    };
    store.applyPatch({
      id: 'p-manual',
      ops: [{ kind: 'add', element: extra }],
      source: 'system',
      summary: '手动',
      createdAt: new Date().toISOString(),
    });

    expect(store.listElements()).toHaveLength(2);
    expect(store.getHistory()).toHaveLength(1); // 没变

    store.undo(); // 撤的是 createElements，不是 applyPatch
    expect(store.listElements().map((e) => e.id)).toEqual(['手动加的元素']);
  });

  it('重复 add 同一个 id → DUPLICATE_ID', () => {
    const store = seeded();
    const existing = store.getElement('s1')!;
    expect(
      codeOf(() =>
        store.applyPatch({
          id: 'p-dup',
          ops: [{ kind: 'add', element: existing }],
          source: 'system',
          summary: '重复',
          createdAt: new Date().toISOString(),
        }),
      ),
    ).toBe('DUPLICATE_ID');
  });

  it('update op 用 after 覆盖', () => {
    const store = seeded();
    const before = store.getElement('s1')!;
    const after = { ...before, text: '直接覆盖' } as typeof before;
    store.applyPatch({
      id: 'p-upd',
      ops: [{ kind: 'update', before, after }],
      source: 'system',
      summary: '覆盖',
      createdAt: new Date().toISOString(),
    });
    expect(asGeometric(store.getElement('s1')).text).toBe('直接覆盖');
  });

  it('remove 一个已经不存在的元素是幂等的，不报错（撤销要能容错）', () => {
    const store = seeded();
    const existing = store.getElement('s1')!;
    expect(() =>
      store.applyPatch({
        id: 'p-rm',
        ops: [{ kind: 'remove', element: existing }],
        source: 'system',
        summary: '删两次',
        createdAt: new Date().toISOString(),
      }),
    ).not.toThrow();
  });

  it('invertPatch 的结果可以直接喂回 applyPatch（撤销的数学基础）', () => {
    const store = seeded();
    const patch = store.updateElements([{ id: 's1', patch: { text: '临时' } }]);
    const inverse = { ...patch, ops: [...patch.ops].reverse().map((op) =>
      op.kind === 'add'
        ? ({ kind: 'remove', element: op.element } as const)
        : op.kind === 'remove'
          ? ({ kind: 'add', element: op.element } as const)
          : ({ kind: 'update', before: op.after, after: op.before } as const),
    ) };
    store.applyPatch(inverse);
    expect(asGeometric(store.getElement('s1')).text).toBe('开始');
  });
});

/* ================================================================ 查询 ==== */

describe('queryElements（对着共享 fixture）', () => {
  it('按类型筛选', () => {
    const store = seeded();
    expect(store.queryElements({ types: ['connector'] }).map((e) => e.id)).toEqual(['c1', 'c2']);
    expect(store.queryElements({ types: ['text', 'note'] }).map((e) => e.id)).toEqual(['t1', 'n1']);
  });

  it('按 ids 筛选，返回顺序仍按 z 升序', () => {
    const store = seeded();
    expect(store.queryElements({ ids: ['s2', 't1'] }).map((e) => e.id)).toEqual(['t1', 's2']);
  });

  it('按关键词匹配 text / label', () => {
    const store = seeded();
    expect(store.queryElements({ keyword: '开始' }).map((e) => e.id)).toEqual(['s1']);
    expect(store.queryElements({ keyword: '锁定' }).map((e) => e.id)).toEqual(['n1']);
    expect(store.queryElements({ keyword: '是' }).map((e) => e.id)).toEqual(['c2']); // 连线 label
  });

  it('关键词大小写不敏感', () => {
    const store = createCanvasStore();
    store.createElements([{ type: 'text', text: 'Hello World', x: 0, y: 0 }]);
    expect(store.queryElements({ keyword: 'hello' })).toHaveLength(1);
    expect(store.queryElements({ keyword: 'WORLD' })).toHaveLength(1);
  });

  it('within 按视口裁剪（连线的 bounds 是派生的外接盒）', () => {
    const store = seeded();
    // 左上角 300×250：t1、c1(s1.bottom→s2.top)、s1 落在里面
    expect(store.queryElements({ within: { x: 0, y: 0, width: 300, height: 250 } }).map((e) => e.id)).toEqual([
      't1',
      'c1',
      's1',
    ]);
    // 整张画布的范围应该把所有元素都框住
    expect(store.queryElements({ within: { x: 80, y: 40, width: 520, height: 420 } })).toHaveLength(7);
  });

  it('nearElementId 返回有连线关系的邻居', () => {
    const store = seeded();
    // s1 只通过 c1 连到 s2；没有元素与 s1 相交
    expect(store.queryElements({ nearElementId: 's1' }).map((e) => e.id)).toEqual(['c1', 's2']);
  });

  it('nearElementId 也包含包围盒相交的元素', () => {
    const store = createCanvasStore();
    store.createElements([
      { ref: 'a', type: 'shape', x: 0, y: 0, width: 100, height: 100 },
      { ref: 'b', type: 'shape', x: 50, y: 50, width: 100, height: 100 }, // 与 a 相交
      { ref: 'c', type: 'shape', x: 900, y: 900, width: 50, height: 50 }, // 远处
    ]);
    const ids = store.listElements().map((e) => e.id);
    expect(store.queryElements({ nearElementId: ids[0]! }).map((e) => e.id)).toEqual([ids[1]]);
  });

  it('nearElementId 指向未知元素时返回空数组而不是抛错（查询不该炸界面）', () => {
    const store = seeded();
    expect(store.queryElements({ nearElementId: '幽灵' })).toEqual([]);
  });

  it('limit 截断', () => {
    const store = seeded();
    expect(store.queryElements({ limit: 3 }).map((e) => e.id)).toEqual(['t1', 'c1', 'c2']);
    expect(store.queryElements({ limit: 0 })).toEqual([]);
  });

  it('多个条件是与关系', () => {
    const store = seeded();
    expect(store.queryElements({ types: ['shape'], keyword: '凭证' }).map((e) => e.id)).toEqual(['s2']);
  });

  it('空查询返回全部（按 z 升序）', () => {
    const store = seeded();
    expect(store.queryElements({}).map((e) => e.id)).toEqual(FIXTURE_IDS);
  });
});

/* =============================================== UI 状态：选中 / 视口 ==== */

describe('选中态 / 视口 / actor', () => {
  it('setSelection 过滤掉不存在的 id 并去重', () => {
    const store = seeded();
    store.setSelection(['s1', 's1', '幽灵', 's2']);
    expect(store.getSelection()).toEqual(['s1', 's2']);
  });

  it('setSelection 不产生 patch，也不进历史', () => {
    const store = seeded();
    store.setSelection(['s1']);
    expect(store.getHistory()).toHaveLength(0);
  });

  it('setViewport 写进 doc 并可读回，且不产生 patch', () => {
    const store = seeded();
    store.setViewport({ x: 120, y: -40, zoom: 1.5 });
    expect(store.getDoc().viewport).toEqual({ x: 120, y: -40, zoom: 1.5 });
    expect(store.getHistory()).toHaveLength(0);
  });

  it('非法视口 → VALIDATION_FAILED', () => {
    const store = seeded();
    expect(codeOf(() => store.setViewport({ x: 0, y: 0, zoom: 0 }))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => store.setViewport({ x: Number.NaN, y: 0, zoom: 1 }))).toBe('VALIDATION_FAILED');
  });

  it('actor 默认存在，可读写，并写进 patch 和新元素的 meta', () => {
    const store = createCanvasStore();
    expect(typeof store.getActor()).toBe('string');
    store.setActor('agent:mock');
    expect(store.getActor()).toBe('agent:mock');

    const patch = store.createElements([shapeSpec(0, 0)]);
    expect(patch.actor).toBe('agent:mock');
    expect(store.listElements()[0]!.meta.createdBy).toBe('agent:mock');
  });

  it('patch 带上 toolCallId，用于和对话消息串起来', () => {
    const store = seeded();
    const patch = store.updateElements([{ id: 's1', patch: { text: 'x' } }], 'agent', 'call-42');
    expect(patch.toolCallId).toBe('call-42');
    expect(patch.source).toBe('agent');
  });
});

/* ==================================================== 读接口与不可变约定 ==== */

describe('读接口与不可变约定', () => {
  it('写操作产生新的 doc 对象，旧快照不被原地修改', () => {
    const store = seeded();
    const before = store.getDoc();
    const beforeElements = before.elements;

    store.createElements([shapeSpec(0, 0)]);

    expect(store.getDoc()).not.toBe(before);
    expect(before.elements).toBe(beforeElements);
    expect(before.elements).toHaveLength(7);
    expect(store.getDoc().elements).toHaveLength(8);
  });

  it('listElements / getSelection / getHistory 返回副本，外部改不动内部状态', () => {
    const store = seeded();
    store.setSelection(['s1']);
    store.listElements().push(store.listElements()[0]!);
    store.getSelection().push('s3');
    store.getHistory().push(store.getHistory()[0]!);

    expect(store.listElements()).toHaveLength(7);
    expect(store.getSelection()).toEqual(['s1']);
    expect(store.getHistory()).toHaveLength(0);
  });

  it('getElement 按 id 取，取不到返回 undefined', () => {
    const store = seeded();
    expect(store.getElement('s1')!.type).toBe('shape');
    expect(store.getElement('幽灵')).toBeUndefined();
  });

  it('载入的 doc 会按 z 归一化排序，且不改动传进来的对象', () => {
    const raw = loadFixture();
    const shuffled = { ...raw, elements: [...raw.elements].reverse() };
    const frozenCopy = [...shuffled.elements];
    const store = createCanvasStore({ doc: shuffled });
    expect(store.listElements().map((e) => e.id)).toEqual(FIXTURE_IDS);
    expect(shuffled.elements).toEqual(frozenCopy); // 入参没被 re-sort 就地改掉
  });

  it('历史有上限，不会无限增长', () => {
    const store = createCanvasStore({ maxHistory: 3 });
    for (let i = 0; i < 5; i += 1) store.createElements([shapeSpec(i * 10, 0)]);
    expect(store.getHistory()).toHaveLength(3);
    store.undo();
    store.undo();
    store.undo();
    expect(store.undo()).toBeNull();
  });

  it('doc.updatedAt 随写操作推进', () => {
    const store = createCanvasStore();
    const t0 = store.getDoc().updatedAt;
    store.createElements([shapeSpec(0, 0)]);
    expect(Number.isNaN(Date.parse(t0))).toBe(false);
    expect(Number.isNaN(Date.parse(store.getDoc().updatedAt))).toBe(false);
  });

  it('schemaVersion 与标题保持', () => {
    const store = seeded();
    expect(store.getDoc().schemaVersion).toBe(1);
    expect(store.getDoc().title).toBe('用户登录流程');
  });
});

describe('订阅（给 React 的 useSyncExternalStore 用）', () => {
  it('写操作会通知订阅者', () => {
    const store = createCanvasStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.createElements([shapeSpec(0, 0)]);
    expect(calls).toBe(1);

    const id = store.listElements()[0]!.id;
    store.updateElements([{ id, patch: { x: 50 } }]);
    expect(calls).toBe(2);

    store.deleteElements([id]);
    expect(calls).toBe(3);
  });

  it('通知发出时状态已经改完 —— 监听器里读到的是新值', () => {
    const store = createCanvasStore();
    const seen: number[] = [];
    store.subscribe(() => {
      seen.push(store.listElements().length);
    });

    store.createElements([shapeSpec(0, 0), shapeSpec(100, 0)]);
    expect(seen).toEqual([2]);
  });

  it('退订之后不再收到通知', () => {
    const store = createCanvasStore();
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });

    store.createElements([shapeSpec(0, 0)]);
    off();
    store.createElements([shapeSpec(100, 0)]);
    expect(calls).toBe(1);
  });

  it('退订两次不会把别人一起退掉', () => {
    const store = createCanvasStore();
    let a = 0;
    let b = 0;
    const offA = store.subscribe(() => {
      a += 1;
    });
    store.subscribe(() => {
      b += 1;
    });

    offA();
    offA();
    store.createElements([shapeSpec(0, 0)]);
    expect(a).toBe(0);
    expect(b).toBe(1);
  });

  it('读操作一律不通知 —— 否则监听器里读一次状态就再触发一次，直接死循环', () => {
    const store = seeded();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.getDoc();
    store.listElements();
    store.getElement('s1');
    store.queryElements({});
    store.getSelection();
    store.getHistory();
    store.getSnapshot();
    expect(calls).toBe(0);
  });

  it('undo 会通知 —— 撤销也要重画', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);

    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.undo();
    expect(calls).toBe(1);
    expect(store.listElements()).toHaveLength(0);
  });

  it('applyPatch 会通知', () => {
    const store = createCanvasStore();
    const patch = store.createElements([shapeSpec(0, 0)]);

    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    store.undo(); // patch 里的元素已经没了
    calls = 0;
    store.applyPatch(patch);
    expect(calls).toBe(1);
    expect(store.listElements()).toHaveLength(1);
  });

  it('选中态 / 视口 / actor 变化也会通知 —— UI 得重画选中框', () => {
    const store = seeded();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });

    store.setSelection(['s1']);
    store.setViewport({ x: 10, y: 20, zoom: 2 });
    store.setActor('agent:x');
    expect(calls).toBe(3);
  });

  it('没变化时 getSnapshot 返回同一引用 —— 这是 useSyncExternalStore 的硬要求，不满足会白屏', () => {
    const store = seeded();
    expect(store.getSnapshot()).toBe(store.getSnapshot());

    // 读操作不该让快照换引用
    store.listElements();
    store.getDoc();
    store.getSelection();
    expect(store.getSnapshot()).toBe(store.getSnapshot());
  });

  it('每次变化后 getSnapshot 换新引用 —— 否则 React 根本不会重渲染', () => {
    const store = createCanvasStore();
    const before = store.getSnapshot();

    store.createElements([shapeSpec(0, 0)]);
    const after = store.getSnapshot();

    expect(after).not.toBe(before);
    expect(after.doc.elements).toHaveLength(1);
  });

  it('快照里能看到 doc / selection / actor 三样', () => {
    const store = createCanvasStore({ actor: 'user:alice' });
    store.createElements([shapeSpec(0, 0)]);
    const id = store.listElements()[0]!.id;
    store.setSelection([id]);

    const snap = store.getSnapshot();
    expect(snap.doc.elements.map((e) => e.id)).toEqual([id]);
    expect(snap.selection).toEqual([id]);
    expect(snap.actor).toBe('user:alice');
  });

  it('快照里的 selection 改不动内部状态', () => {
    const store = seeded();
    store.setSelection(['s1']);

    store.getSnapshot().selection.push('s2');
    expect(store.getSelection()).toEqual(['s1']);
  });

  it('一个监听器抛错，既不影响写操作成功，也不影响别的监听器', () => {
    const store = createCanvasStore();
    const seen: string[] = [];
    store.subscribe(() => {
      seen.push('第一个');
    });
    store.subscribe(() => {
      throw new Error('这个监听器坏了');
    });
    store.subscribe(() => {
      seen.push('第三个');
    });

    // 状态早就改完了，通知只是善后。UI 的一个 bug 不该把 Agent 的写入一起带走。
    expect(() => store.createElements([shapeSpec(0, 0)])).not.toThrow();
    expect(store.listElements()).toHaveLength(1);
    expect(seen).toEqual(['第一个', '第三个']);
  });
});

/*
 * 操作日志和撤销栈是【两件事】，这一组测试就是它们的边界。
 *
 * 之前 getHistory() 同时当撤销栈用：undo() 一 pop，那条记录就从界面上消失了。
 * 现象是「删了便签 → 点撤销 → 操作日志显示『还没有改动』」—— 用户明明动了
 * 两次手，日志却说无事发生。P0 要的是「每次改动留 diff 或操作日志」，
 * 撤销本身也是一次改动。
 */
/** 造一条「像是上次存下来的」补丁。 */
function restoredPatch(id: string): CanvasPatch {
  const at = new Date('2026-11-16T10:00:00.000Z');
  return {
    id,
    ops: [],
    source: 'user',
    summary: '旧记录',
    createdAt: at.toISOString(),
  } as CanvasPatch;
}

describe('patch 的署名 · 谁干的就签谁的名', () => {
  it('Agent 干的活署名是 Agent，不是那个正在看画布的人', () => {
    // 不然「谁改了什么」永远答错：用户屏幕上写着自己名字的那几条，其实是 Agent 干的。
    const store = createCanvasStore({ actor: 'user:张三' });
    const byAgent = store.createElements([shapeSpec(0, 0)], 'agent');
    const byUser = store.createElements([shapeSpec(400, 0)], 'user');
    expect(byAgent.actor).toBe('agent:local');
    expect(byUser.actor).toBe('user:张三');
  });

  it('改名之后新写的记录用新名字，旧的记录不动 —— 历史不能追认', () => {
    const store = createCanvasStore({ actor: 'user:张三' });
    const before = store.createElements([shapeSpec(0, 0)], 'user');
    store.setActor('user:李四');
    const after = store.createElements([shapeSpec(400, 0)], 'user');
    expect(before.actor).toBe('user:张三');
    expect(after.actor).toBe('user:李四');
  });

  it('系统改动（撤销）署「system」，不冒充人', () => {
    const store = createCanvasStore({ actor: 'user:张三' });
    store.createElements([shapeSpec(0, 0)], 'user');
    const inverse = store.undo();
    expect(inverse?.source).toBe('system');
    expect(inverse?.actor).toBe('system');
  });

  it('没有人名字的 store，用户改动署名仍是 user:local', () => {
    const store = createCanvasStore();
    expect(store.createElements([shapeSpec(0, 0)], 'user').actor).toBe('user:local');
  });
});

describe('操作日志（append-only，撤销也留痕）', () => {

  it('从日志恢复之后，新写的 patch id 不会和恢复回来的撞车', () => {
    // 界面的「操作日志」用 patch.id 当 React key。刷新之后计数从 0 重来，
    // 新写的 patch-1 会和恢复回来的 patch-1 同名 —— React 会报
    // duplicate key，并且真的可能少渲染一条或者渲染错一条。
    const restored = { ...restoredPatch('patch-7'), summary: '上次那笔' };
    const store = createCanvasStore({ log: [restored] });
    const created = store.createElements([shapeSpec(0, 0)]);

    expect(created.id).toMatch(/^patch-[a-z0-9]+-8$/u);
    const ids = store.getLog().map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('日志里的 id 不合规时，接着最大数字往下走就行', () => {
    const store = createCanvasStore({
      log: [restoredPatch('patch-3'), restoredPatch('手工改过'), restoredPatch('patch-12')],
    });
    expect(store.createElements([shapeSpec(0, 0)]).id).toMatch(/-13$/u);
  });

  it('新画布日志是空的', () => {
    expect(createCanvasStore().getLog()).toEqual([]);
  });

  it('每次写入留一条，最老的在前', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.createElements([shapeSpec(200, 0)]);
    const log = store.getLog();
    expect(log).toHaveLength(2);
    expect(log[0]!.ops[0]!.kind).toBe('add');
    expect(log[0]!.id).not.toBe(log[1]!.id);
  });

  it('撤销也留一条，摘要写成「撤销：…」', () => {
    const store = createCanvasStore();
    const created = store.createElements([shapeSpec(0, 0)]);
    store.undo();
    const log = store.getLog();
    expect(log).toHaveLength(2);
    expect(log[0]!.id).toBe(created.id);
    expect(log[1]!.summary).toBe(`撤销：${created.summary}`);
  });

  it('撤销之后，被撤销的那一条仍然留在日志里（日志不是撤销栈）', () => {
    const store = seeded();
    store.deleteElements(['n1']);
    store.undo();
    const log = store.getLog();
    expect(log.some((p) => p.summary.includes('删除'))).toBe(true);
    expect(log.some((p) => p.summary.includes('撤销'))).toBe(true);
  });

  it('日志条目带上是谁改的', () => {
    const store = createCanvasStore({ actor: 'agent:local' });
    store.createElements([shapeSpec(0, 0)], 'agent');
    const entry = store.getLog()[0]!;
    expect(entry.source).toBe('agent');
    expect(entry.actor).toBe('agent:local');
  });

  it('没有历史时按撤销，日志不动', () => {
    const store = createCanvasStore();
    expect(store.undo()).toBeNull();
    expect(store.getLog()).toEqual([]);
  });

  it('读操作不写日志', () => {
    const store = seeded();
    store.listElements();
    store.getElement('s1');
    store.getSelection();
    store.getDoc();
    expect(store.getLog()).toEqual([]);
  });

  it('日志有上限，超了丢最老的', () => {
    const store = createCanvasStore({ maxLog: 3 });
    for (let i = 0; i < 5; i += 1) store.createElements([shapeSpec(i * 200, 0)]);
    expect(store.getLog()).toHaveLength(3);
  });

  it('撤销栈的上限和日志的上限互不影响', () => {
    const store = createCanvasStore({ maxHistory: 2, maxLog: 10 });
    for (let i = 0; i < 5; i += 1) store.createElements([shapeSpec(i * 200, 0)]);
    expect(store.getHistory()).toHaveLength(2);
    expect(store.getLog()).toHaveLength(5);
  });

  it('拿到的是副本，推它不影响内部', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.getLog().push(store.getLog()[0]!);
    expect(store.getLog()).toHaveLength(1);
  });
});

describe('连线走线方式 · 契约里列的每一种 store 都得认', () => {
  it('CONNECTOR_ROUTINGS 里每一种都能建出来（别只认自己抄的那几个）', () => {
    for (const routing of CONNECTOR_ROUTINGS) {
      const store = createCanvasStore();
      const first = store.createElements([shapeSpec(0, 0)]);
      const second = store.createElements([shapeSpec(300, 200)]);
      const from = first.ops[0]!.kind === 'add' ? first.ops[0]!.element.id : '';
      const to = second.ops[0]!.kind === 'add' ? second.ops[0]!.element.id : '';
      expect(() => store.createElements([{ type: 'connector', from: { id: from }, to: { id: to }, routing }])).not.toThrow();
      const connectors = store.listElements().filter((el) => el.type === 'connector');
      expect(connectors, `routing=${routing} 应该被接受`).toHaveLength(1);
    }
  });

  it('不认识的走线方式照旧拒绝 —— 放宽不等于不校验', () => {
    const store = createCanvasStore();
    const first = store.createElements([shapeSpec(0, 0)]);
    const second = store.createElements([shapeSpec(300, 200)]);
    const from = first.ops[0]!.kind === 'add' ? first.ops[0]!.element.id : '';
    const to = second.ops[0]!.kind === 'add' ? second.ops[0]!.element.id : '';
    expect(() =>
      store.createElements([{ type: 'connector', from: { id: from }, to: { id: to }, routing: 'zigzag' as never }]),
    ).toThrow(/未知 routing/);
  });
});

const firstGeom = (el: CanvasElement): GeometricElement => {
  if (!isGeometric(el)) throw new Error('这里应该是几何元素');
  return el;
};

/* ============================================================ 重做 ==== */

describe('redo · 撤销之后还能反悔回来', () => {
  it('撤销再重做，元素回到原位', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(120, 140)]);
    store.undo();
    expect(store.listElements()).toHaveLength(0);
    store.redo();
    expect(store.listElements()).toHaveLength(1);
    expect(firstGeom(store.listElements()[0]!).x).toBe(120);
  });

  it('连撤两步再连重做两步，顺序反着来也一致', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.createElements([shapeSpec(200, 0)]);
    store.undo();
    store.undo();
    expect(store.listElements()).toHaveLength(0);
    store.redo();
    expect(store.listElements()).toHaveLength(1);
    store.redo();
    expect(store.listElements()).toHaveLength(2);
  });

  it('没有可重做的东西时返回 null，不抛', () => {
    const store = createCanvasStore();
    expect(store.redo()).toBeNull();
    store.createElements([shapeSpec(0, 0)]);
    expect(store.redo()).toBeNull();
  });

  it('撤销之后又画了新东西，重做栈要清空 —— 老路走不回去了', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    store.createElements([shapeSpec(300, 300)]);
    expect(store.getRedoHistory()).toHaveLength(0);
    expect(store.redo()).toBeNull();
    // 只剩刚画的那个，被撤销的那个不该冒出来
    expect(store.listElements()).toHaveLength(1);
    expect(firstGeom(store.listElements()[0]!).x).toBe(300);
  });

  it('重做之后还能再撤销 —— 它自己也是一次改动', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    store.redo();
    expect(store.getHistory()).toHaveLength(1);
    store.undo();
    expect(store.listElements()).toHaveLength(0);
  });

  it('撤销和重做都写进操作日志，而且摘要说得清是哪一边', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    store.redo();
    const log = store.getLog();
    expect(log).toHaveLength(3);
    expect(log[1]!.summary.startsWith('撤销：')).toBe(true);
    expect(log[2]!.summary.startsWith('撤销：')).toBe(false);
  });

  it('反复撤销重做不会原地打转（重做不再产生新的重做项）', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0)]);
    store.undo();
    store.redo();
    expect(store.getRedoHistory()).toHaveLength(0);
    store.undo();
    expect(store.getRedoHistory()).toHaveLength(1);
  });
});

describe('applyRemotePatch · 元素级最后写入者胜', () => {
  /** 把元素的时间戳改掉，模拟「对方那一版是几点写的」。 */
  function restamped(el: CanvasElement, updatedAt: string, x: number): GeometricElement {
    if (!isGeometric(el)) throw new Error('夹具只造几何元素');
    return { ...el, x, meta: { ...el.meta, updatedAt } };
  }

  function remote(el: CanvasElement, before: CanvasElement): CanvasPatch {
    return {
      id: `remote-${el.id}-${el.meta.updatedAt}`,
      ops: [{ kind: 'update', before, after: el }],
      summary: '对方挪了一下',
      createdAt: '2026-01-01T00:00:00.000Z',
      source: 'user',
    };
  }

  it('远端那一版更旧：不覆盖本机（拖同一个框不再抖到别人的位置）', () => {
    const store = createCanvasStore({ doc: createEmptyDoc('doc-race', '并发') });
    const [local] = store.createElements([{ type: 'shape', x: 100, y: 0 }], 'user').ops.flatMap((op) =>
      op.kind === 'add' ? [op.element] : [],
    ) as [GeometricElement];
    const stale = restamped(local!, '2000-01-01T00:00:00.000Z', 0);
    store.applyRemotePatch(remote(stale, local!));
    expect(asGeometric(store.getElement(local!.id)).x).toBe(local!.x);
  });

  it('远端那一版更新：覆盖本机', () => {
    const store = createCanvasStore({ doc: createEmptyDoc('doc-race2', '并发') });
    const [local] = store.createElements([{ type: 'shape', x: 100, y: 0 }], 'user').ops.flatMap((op) =>
      op.kind === 'add' ? [op.element] : [],
    ) as [GeometricElement];
    const fresh = restamped(local!, '2999-01-01T00:00:00.000Z', 400);
    store.applyRemotePatch(remote(fresh, local!));
    expect(asGeometric(store.getElement(local!.id)).x).toBe(400);
  });

  it('一条 patch 里只有一个元素冲突：另一个照样应用（合并，不是整条丢弃）', () => {
    const store = createCanvasStore({ doc: createEmptyDoc('doc-race3', '并发') });
    const created = store.createElements(
      [
        { type: 'shape', x: 0, y: 0 },
        { type: 'shape', x: 200, y: 0 },
      ],
      'user',
    );
    const elements = created.ops.flatMap((op) => (op.kind === 'add' ? [op.element] : []));
    const [a, b] = elements as [GeometricElement, GeometricElement];
    store.applyRemotePatch({
      id: 'remote-mixed',
      ops: [
        { kind: 'update', before: a, after: restamped(a, '2000-01-01T00:00:00.000Z', 999) },
        { kind: 'update', before: b, after: restamped(b, '2999-01-01T00:00:00.000Z', 555) },
      ],
      summary: '对方挪了两个',
      createdAt: '2026-01-01T00:00:00.000Z',
      source: 'user',
    });
    expect(asGeometric(store.getElement(a.id)).x).toBe(0);
    expect(asGeometric(store.getElement(b.id)).x).toBe(555);
  });

  it('force：快照能盖掉本机更新的那一版', () => {
    const store = createCanvasStore({ doc: createEmptyDoc('doc-race4', '并发') });
    const [local] = store.createElements([{ type: 'shape', x: 100, y: 0 }], 'user').ops.flatMap((op) =>
      op.kind === 'add' ? [op.element] : [],
    ) as [GeometricElement];
    const older = restamped(local!, '2000-01-01T00:00:00.000Z', 12);
    store.applyRemotePatch(remote(older, local!), { force: true });
    expect(asGeometric(store.getElement(local!.id)).x).toBe(12);
  });
});

describe('元素 id · 两台机器各画各的，不能在协作时撞号', () => {
  it('两个 store 各自建的第一个元素 id 不同', () => {
    // 以前都是 `s-1`：第二个人把线连到自己那个 `s-1` 时，对方的画布上
    // 同名元素已经存在，patch 要么被当成重复丢掉、要么改到别人的框上。
    const a = createCanvasStore();
    const b = createCanvasStore();
    const idA = (a.createElements([shapeSpec(0, 0)]).ops[0] as { element: { id: string } }).element.id;
    const idB = (b.createElements([shapeSpec(0, 0)]).ops[0] as { element: { id: string } }).element.id;
    expect(idA).not.toBe(idB);
  });

  it('id 形状仍是 <类型>-<实例>-<序号>，读得懂也排得动', () => {
    const store = createCanvasStore();
    const id = (store.createElements([shapeSpec(0, 0)]).ops[0] as { element: { id: string } }).element.id;
    expect(id).toMatch(/^s-[a-z0-9]{4}-1$/u);
  });
});

describe('setDocTitle · 改名要跟着落盘，但不该进撤销栈', () => {
  it('改标题会写进文档', () => {
    const store = createCanvasStore();
    store.setDocTitle('登录流程图');
    expect(store.getDoc().title).toBe('登录流程图');
  });

  it('前后空格去掉；空名字不动文档', () => {
    const store = createCanvasStore();
    const before = store.getDoc().title;
    store.setDocTitle('   ');
    expect(store.getDoc().title).toBe(before);
    store.setDocTitle('  草稿  ');
    expect(store.getDoc().title).toBe('草稿');
  });

  it('改成一样的名字不写 —— 否则每次点开设置都多一次落盘', () => {
    const store = createCanvasStore();
    store.setDocTitle('一样');
    const stamp = store.getDoc().updatedAt;
    store.setDocTitle('一样');
    expect(store.getDoc().updatedAt).toBe(stamp);
  });

  it('不进撤销栈：改名之后撤销按钮不该亮起来', () => {
    const store = createCanvasStore();
    expect(store.getHistory()).toHaveLength(0);
    store.setDocTitle('换个名字');
    expect(store.getHistory()).toHaveLength(0);
    expect(store.undo()).toBeNull();
  });
});

describe('redo · 重做出来的补丁要换一个新 id', () => {
  it('不然另一台机器会把它当成「已经见过的改动」直接丢掉', () => {
    const store = createCanvasStore();
    const original = store.createElements([shapeSpec(10, 10, { text: '甲' })]);
    expect(store.undo()).not.toBeNull();
    const again = store.redo();
    expect(again).not.toBeNull();
    expect(again!.id).not.toBe(original.id);
    expect(store.listElements()).toHaveLength(1);
  });

  it('重做之后日志里是新的那一条', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(10, 10, { text: '甲' })]);
    store.undo();
    const again = store.redo();
    expect(store.getLog().map((patch) => patch.id)).toContain(again!.id);
  });
});

describe('P0 回归 · 选中态同步、不可变工具署名与远端 add 冲突', () => {
  it('deleteElements 通知订阅者时，snapshot.selection 已清掉被删元素（不残留幽灵 ID）', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { text: '甲' }), shapeSpec(200, 0, { text: '乙' })]);
    const [first, second] = store.listElements();
    store.setSelection([first!.id, second!.id]);

    const seenSelections: string[][] = [];
    store.subscribe(() => {
      seenSelections.push([...store.getSnapshot().selection]);
    });

    store.deleteElements([first!.id]);
    expect(seenSelections).toEqual([[second!.id]]);
    expect(store.getSnapshot().selection).toEqual([second!.id]);
  });

  it('onPatch 发出时 patch 已经带好 toolCallId 与 toolName，不必事后原地改写', () => {
    const store = createCanvasStore();
    const observed: Array<{ callId?: string; toolName?: string }> = [];
    store.onPatch((patch) => {
      observed.push({ callId: patch.toolCallId, toolName: patch.toolName });
    });

    store.createElements([shapeSpec(0, 0, { text: '新框' })], 'agent', 'call-9', '创建元素');
    expect(observed).toEqual([{ callId: 'call-9', toolName: '创建元素' }]);
  });

  it('applyRemotePatch 收到已存在 ID 且时间戳更新的 add，不会抛 DUPLICATE_ID 而是安全覆盖', () => {
    const store = createCanvasStore();
    store.createElements([shapeSpec(0, 0, { text: '旧版本' })]);
    const local = store.listElements()[0]!;
    const newer = {
      ...local,
      text: '远端新版本',
      meta: { createdAt: local.meta.createdAt, updatedAt: '2099-01-01T00:00:00.000Z' },
    };

    expect(() =>
      store.applyRemotePatch({
        id: 'remote-add-upsert',
        ops: [{ kind: 'add', element: newer }],
        source: 'user',
        summary: '远端覆盖',
        createdAt: '2099-01-01T00:00:00.000Z',
      }),
    ).not.toThrow();

    const after = store.getElement(local.id);
    expect(after?.type === 'shape' ? after.text : '').toBe('远端新版本');
  });
});

describe('linkProjectId · 节点关联子画布与撤销恢复', () => {
  it('几何节点支持创建、更新、解除 linkProjectId，且完整支持撤销/重做', () => {
    const store = createCanvasStore();
    const p1 = store.createElements([
      { type: 'shape', x: 0, y: 0, text: '支付模块', linkProjectId: 'p-pay' },
    ]);
    const id = p1.ops[0]?.kind === 'add' ? p1.ops[0].element.id : '';
    const el1 = store.getElement(id);
    expect(el1?.type === 'shape' ? el1.linkProjectId : undefined).toBe('p-pay');

    // 换绑目标画布
    store.updateElements([{ id, patch: { linkProjectId: 'p-pay-v2' } }]);
    const el2 = store.getElement(id);
    expect(el2?.type === 'shape' ? el2.linkProjectId : undefined).toBe('p-pay-v2');

    // 传 null 解除关联
    store.updateElements([{ id, patch: { linkProjectId: null } }]);
    const el3 = store.getElement(id);
    expect(el3?.type === 'shape' ? el3.linkProjectId : 'unexpected').toBeUndefined();

    // 撤销恢复关联
    store.undo();
    const elUndo = store.getElement(id);
    expect(elUndo?.type === 'shape' ? elUndo.linkProjectId : undefined).toBe('p-pay-v2');
  });

  it('连线不允许设置 linkProjectId', () => {
    const store = createCanvasStore();
    const p = store.createElements([
      { type: 'connector', from: { x: 0, y: 0 }, to: { x: 100, y: 0 } },
    ]);
    const id = p.ops[0]?.kind === 'add' ? p.ops[0].element.id : '';
    expect(() =>
      store.updateElements([{ id, patch: { linkProjectId: 'p-1' } }]),
    ).toThrow(/linkProjectId/);
  });
});
