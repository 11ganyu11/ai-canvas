import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import { CANVAS_SCHEMA_VERSION } from '../../types/canvas';
import type { CanvasDoc, CanvasElement, ShapeElement } from '../../types/canvas';
import type { ElementTreeNode } from '../protocol';
import { DEFAULT_CANVAS_SIZE, createContextBuilder } from './builder';

/* ============================================================ 测试基建 ==== */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const TS = '2026-01-01T00:00:00.000Z';

function loadFixture(): CanvasDoc {
  return JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
}

/** 样例画布（7 个元素，viewport 是 {0,0,1}）。 */
function fixtureStore() {
  return createCanvasStore({ doc: loadFixture() });
}

/** 造一张可控的小画布，viewport 固定成 {0,0,1}。 */
function docWith(elements: CanvasElement[]): CanvasDoc {
  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id: 'doc-b',
    title: '预算测试',
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: TS,
  };
}

function shapeEl(
  id: string,
  z: number,
  x: number,
  y: number,
  text = '',
  width = 160,
  height = 60,
): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width,
    height,
    rotation: 0,
    text,
    z,
    style: {},
    meta: { createdAt: TS, updatedAt: TS },
  };
}

function storeWith(elements: CanvasElement[]) {
  return createCanvasStore({ doc: docWith(elements) });
}

/** 把树里所有节点的 id 摊平，用来断言「谁被放进去了」「有没有重复出现」。 */
function collectIds(nodes: ElementTreeNode[]): string[] {
  return nodes.flatMap((n) => [n.element.id, ...collectIds(n.children)]);
}

/* ============================================================== summary ==== */

describe('createContextBuilder · summary', () => {
  it('汇总整张画布的规模、类型分布与标题', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.summary.canvasId).toBe('doc-demo-login');
    expect(b.summary.title).toBe('用户登录流程');
    expect(b.summary.elementCount).toBe(7);
    expect(b.summary.countsByType).toEqual({ text: 1, shape: 3, note: 1, connector: 2 });
  });

  it('countsByType 四个键永远都在，哪怕该类型一个元素都没有', () => {
    const b = createContextBuilder().build({ store: storeWith([shapeEl('s1', 1, 0, 0)]) });

    expect(b.summary.countsByType).toEqual({ text: 0, shape: 1, note: 0, connector: 0 });
  });

  it('contentBounds 走 unionBounds，连线端点不会被算成 (0,0)', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.summary.contentBounds).toEqual({ x: 80, y: 40, width: 520, height: 420 });
  });

  it('空画布的 contentBounds 是 null（不是 {0,0,0,0}）', () => {
    const b = createContextBuilder().build({ store: storeWith([]) });

    expect(b.summary.contentBounds).toBeNull();
    expect(b.summary.elementCount).toBe(0);
  });

  it('textDigest 是各元素文本的极简摘要，连线取 label', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.summary.textDigest).toContain('用户登录流程');
    expect(b.summary.textDigest).toContain('凭证有效？');
    expect(b.summary.textDigest).toContain('锁定');
    expect(b.summary.textDigest).toContain('是');
  });

  it('把当前 viewport 原样带给模型', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.summary.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it('没选中任何元素时 selectedCount 是 0', () => {
    expect(createContextBuilder().build({ store: fixtureStore() }).summary.selectedCount).toBe(0);
  });

  it('选中 2 个时 selectedCount 是 2', () => {
    const store = fixtureStore();
    store.setSelection(['s1', 's2']);

    expect(createContextBuilder().build({ store }).summary.selectedCount).toBe(2);
  });
});

/* ============================================================= selected ==== */

describe('createContextBuilder · selected', () => {
  it('没有选中时三段都是空的', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.selected.ids).toEqual([]);
    expect(b.selected.elements).toEqual([]);
    expect(b.selected.internalConnectors).toEqual([]);
  });

  it('选中 s1、s2 时 c1 出现在 internalConnectors 里', () => {
    const store = fixtureStore();
    store.setSelection(['s1', 's2']);

    const b = createContextBuilder().build({ store });

    expect(b.selected.internalConnectors).toEqual([{ id: 'c1', from: 's1', to: 's2', label: '' }]);
  });

  it('只选 s1 时 internalConnectors 是空的（c1 另一头 s2 没选中）', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    expect(createContextBuilder().build({ store }).selected.internalConnectors).toEqual([]);
  });

  it('选中元素带完整 digest（bounds 是真几何，不是零）', () => {
    const store = fixtureStore();
    store.setSelection(['s2']);

    const digest = createContextBuilder().build({ store }).selected.elements[0]!;

    expect(digest.id).toBe('s2');
    expect(digest.type).toBe('shape');
    expect(digest.shape).toBe('diamond');
    expect(digest.bounds).toEqual({ x: 120, y: 260, width: 160, height: 80 });
  });

  it('选中元素的 degree 反映它连了几条线', () => {
    const store = fixtureStore();
    store.setSelection(['s2']);

    // s2 上有 c1 进、c2 出
    expect(createContextBuilder().build({ store }).selected.elements[0]!.degree).toBe(2);
  });
});

/* =============================================================== nearby ==== */

describe('createContextBuilder · nearby', () => {
  it('没选中就没有 anchor，也不瞎猜邻居', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.nearby.anchorIds).toEqual([]);
    expect(b.nearby.items).toEqual([]);
  });

  it('选中 s1：连着的 s2 排在更近的 t1 前面', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    const b = createContextBuilder().build({ store });

    expect(b.nearby.anchorIds).toEqual(['s1']);
    expect(b.nearby.items.map((i) => i.element.id)).toEqual(['s2', 't1', 'n1', 's3']);
    expect(b.nearby.items[0]!.relation).toBe('connected');
    expect(b.nearby.items[0]!.distance).toBe(60);
  });

  it('邻居的距离是包围盒间距（贴着是 0，不是中心点距离）', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    const byId = new Map(createContextBuilder().build({ store }).nearby.items.map((i) => [i.element.id, i]));

    expect(byId.get('s2')!.distance).toBe(60); // s1 底 200 → s2 顶 260
    expect(byId.get('t1')!.distance).toBe(60); // s1 顶 140 → t1 底 80
    expect(byId.get('s3')!.distance).toBe(200);
  });

  it('连线本身不进邻居列表（连线是关系，不是邻居）', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    const items = createContextBuilder().build({ store }).nearby.items;

    expect(items.every((i) => i.element.type !== 'connector')).toBe(true);
  });

  it('被选中的元素不出现在自己的邻居列表里', () => {
    const store = fixtureStore();
    store.setSelection(['s1', 's2']);

    const ids = createContextBuilder().build({ store }).nearby.items.map((i) => i.element.id);

    expect(ids).not.toContain('s1');
    expect(ids).not.toContain('s2');
  });

  it('距离取「到最近那个锚点」，且与锚点给入顺序无关', () => {
    // n1(400,260,200,120) 到 s1(120,140,160,60) 是 √18000≈134.164；
    // 到 s3(120,400,160,60) 是 √14800≈121.655 —— s3 更近，所以取 121.655。
    const expected = Math.sqrt(14800);

    const a = fixtureStore();
    a.setSelection(['s1', 's3']);
    const b = fixtureStore();
    b.setSelection(['s3', 's1']);

    const findN1 = (store: typeof a) =>
      createContextBuilder().build({ store }).nearby.items.find((i) => i.element.id === 'n1')!;

    expect(findN1(a).distance).toBeCloseTo(expected, 2);
    expect(findN1(b).distance).toBeCloseTo(expected, 2);
  });

  it('完全包在锚点里的元素 relation 是 contained', () => {
    const store = storeWith([
      shapeEl('big', 1, 0, 0, '', 400, 400),
      shapeEl('small', 2, 50, 50, '', 100, 100),
    ]);
    store.setSelection(['big']);

    const item = createContextBuilder().build({ store }).nearby.items.find((i) => i.element.id === 'small')!;

    expect(item.relation).toBe('contained');
    expect(item.distance).toBe(0);
  });

  it('太远的元素不进邻居列表，400px 之外就不叫附近了', () => {
    const store = storeWith([shapeEl('a', 1, 0, 0), shapeEl('far', 2, 0, 5000)]);
    store.setSelection(['a']);

    expect(createContextBuilder().build({ store }).nearby.items).toEqual([]);
  });

  it('邻居最多 12 个，超了按距离截断', () => {
    const elements = [shapeEl('anchor', 0, 0, 0, '', 100, 100)];
    for (let i = 0; i < 20; i += 1) elements.push(shapeEl(`n${i}`, i + 1, 0, 200 + i * 10, '', 100, 100));
    const store = storeWith(elements);
    store.setSelection(['anchor']);

    const items = createContextBuilder().build({ store }).nearby.items;

    expect(items).toHaveLength(12);
    expect(items[0]!.element.id).toBe('n0');
  });
});

/* ================================================================= tree ==== */

describe('createContextBuilder · tree', () => {
  it('没有连线的画布，每个元素都是根', () => {
    const store = storeWith([shapeEl('a', 1, 0, 0), shapeEl('b', 2, 0, 100)]);

    const b = createContextBuilder().build({ store });

    expect(collectIds(b.tree.roots).sort()).toEqual(['a', 'b']);
    expect(b.tree.roots.every((r) => r.relation === 'root')).toBe(true);
  });

  it('s1 → s2 → s3 连成一条链，t1 和 n1 是独立根', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['t1', 's1', 'n1']);

    const s1 = b.tree.roots.find((r) => r.element.id === 's1')!;
    expect(s1.children.map((c) => c.element.id)).toEqual(['s2']);
    expect(s1.children[0]!.relation).toBe('connector');
    expect(s1.children[0]!.children[0]!.element.id).toBe('s3');
    expect(s1.children[0]!.children[0]!.children).toEqual([]);
  });

  it('连线自己不占树节点，只表达父子关系', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(collectIds(b.tree.roots)).not.toContain('c1');
    expect(collectIds(b.tree.roots)).not.toContain('c2');
  });

  it('无环画布 hasCycle 是 false', () => {
    expect(createContextBuilder().build({ store: fixtureStore() }).tree.hasCycle).toBe(false);
  });

  it('s3 连回 s1 时 hasCycle 变 true，且每个元素只出现一次', () => {
    const store = fixtureStore();
    store.createElements([
      {
        type: 'connector',
        from: { id: 's3', anchor: 'bottom' },
        to: { id: 's1', anchor: 'top' },
        routing: 'orthogonal',
      },
    ]);

    const b = createContextBuilder().build({ store });
    const ids = collectIds(b.tree.roots);

    expect(b.tree.hasCycle).toBe(true);
    expect(ids.filter((id) => id === 's1')).toHaveLength(1);
    expect(ids.filter((id) => id === 's2')).toHaveLength(1);
    expect(ids.filter((id) => id === 's3')).toHaveLength(1);
  });

  it('包含关系也进树，relation 是 containment', () => {
    const store = storeWith([
      shapeEl('big', 1, 0, 0, '', 400, 400),
      shapeEl('small', 2, 50, 50, '', 100, 100),
    ]);

    const b = createContextBuilder().build({ store });
    const big = b.tree.roots.find((r) => r.element.id === 'big')!;

    expect(big.children.map((c) => c.element.id)).toEqual(['small']);
    expect(big.children[0]!.relation).toBe('containment');
  });

  it('有连线时以连线为准，containment 让位', () => {
    const store = storeWith([
      shapeEl('big', 1, 0, 0, '', 400, 400),
      shapeEl('small', 2, 50, 50, '', 100, 100),
      shapeEl('other', 3, 900, 0, '', 100, 100),
    ]);
    store.createElements([
      { type: 'connector', from: { id: 'other', anchor: 'auto' }, to: { id: 'small', anchor: 'auto' } },
    ]);

    const b = createContextBuilder().build({ store });
    const big = b.tree.roots.find((r) => r.element.id === 'big')!;
    const other = b.tree.roots.find((r) => r.element.id === 'other')!;

    expect(big.children).toEqual([]);
    expect(other.children[0]!.element.id).toBe('small');
    expect(other.children[0]!.relation).toBe('connector');
  });
});

/* =============================================================== budget ==== */

describe('createContextBuilder · budget 与裁剪', () => {
  it('默认预算装得下就不裁剪', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.budget.usedElements).toBe(7);
    expect(b.budget.droppedElements).toBe(0);
    expect(b.summary.truncated).toBe(false);
    expect(b.summary.droppedCount).toBe(0);
  });

  it('默认策略就是五档优先级', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(b.budget.strategy).toEqual(['selected', 'connected', 'viewport', 'keyword', 'rest']);
  });

  it('maxElements 卡住时 truncated / droppedCount 会告诉模型「你看少了」', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    const b = createContextBuilder().build({ store, budget: { maxElements: 3 } });

    expect(b.budget.usedElements).toBe(3);
    expect(b.budget.droppedElements).toBe(4);
    expect(b.summary.truncated).toBe(true);
    expect(b.summary.droppedCount).toBe(4);
  });

  it('选中的元素永远不被裁掉，用户指过的东西最优先', () => {
    const store = storeWith([shapeEl('a', 1, 0, 0), shapeEl('b', 2, 0, 100), shapeEl('c', 3, 0, 200)]);
    store.setSelection(['a', 'b', 'c']);

    const b = createContextBuilder().build({ store, budget: { maxElements: 1 } });

    expect(b.selected.ids).toEqual(store.getSelection());
    expect(b.selected.elements).toHaveLength(3);
    // 关键：它们不只是被记在 selected 里，而是真的被注入了（tree 只装 includedSet 里的元素）。
    expect(collectIds(b.tree.roots).sort()).toEqual(['a', 'b', 'c']);
    expect(b.budget.usedElements).toBe(3);
    expect(b.budget.droppedElements).toBe(0);
    expect(b.summary.truncated).toBe(false);
  });

  it('视口内的元素优先于「其余」', () => {
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000),
      shapeEl('e2', 2, 0, 20100),
      shapeEl('e3', 3, 0, 0),
      shapeEl('e4', 4, 0, 100),
    ]);

    const b = createContextBuilder().build({ store, budget: { maxElements: 2 } });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['e3', 'e4']);
  });

  it('显式给 strategy 就按给的来，只留 rest 时退化成按 z 顺序取', () => {
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000),
      shapeEl('e2', 2, 0, 20100),
      shapeEl('e3', 3, 0, 0),
      shapeEl('e4', 4, 0, 100),
    ]);

    const b = createContextBuilder().build({ store, budget: { maxElements: 2, strategy: ['rest'] } });

    expect(b.budget.strategy).toEqual(['rest']);
    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['e1', 'e2']);
  });

  it('关键词命中的元素优先于「其余」，哪怕它在视口外、z 又大', () => {
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000, '普通节点'),
      shapeEl('e2', 2, 0, 20100, '普通节点'),
      shapeEl('e5', 5, 0, 20400, '锁定账号'),
    ]);

    const b = createContextBuilder().build({ store, query: '锁定', budget: { maxElements: 1 } });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['e5']);
  });

  it('用户说一整句话时，关键词桶照样能挑出元素 —— 整串子串匹配在这里是全空的', () => {
    // 「把开始那个框删掉」作为一个整体不是任何元素的子串。
    // 只有把句子切成词才找得到叫「开始」的那个元素。
    // 「开始」故意放在 z 更大的位置：只靠 z 顺序会先取到「结束」，测不出检索有没有生效。
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000, '结束'),
      shapeEl('e2', 2, 0, 20100, '开始'),
    ]);

    const b = createContextBuilder().build({ store, query: '把开始那个框删掉', budget: { maxElements: 1 } });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['e2']);
  });

  it('按类型名也能被检索到：问「便签」，便签的文字里一个「便签」都没有', () => {
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000, '普通节点'),
      { id: 'e9', type: 'note', x: 0, y: 20100, width: 160, height: 60, rotation: 0, text: '连续失败 3 次', z: 9, style: {}, meta: {} } as CanvasElement,
    ]);

    const b = createContextBuilder().build({ store, query: '便签', budget: { maxElements: 1 } });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['e9']);
  });

  it('maxChars 也会卡住，usedChars 从不超过上限', () => {
    const store = storeWith([
      shapeEl('e1', 1, 0, 20000, '节点一'),
      shapeEl('e2', 2, 0, 20100, '节点二'),
      shapeEl('e3', 3, 0, 20200, '节点三'),
      shapeEl('e4', 4, 0, 20300, '节点四'),
      shapeEl('e5', 5, 0, 20400, '节点五'),
      shapeEl('e6', 6, 0, 20500, '节点六'),
    ]);

    const b = createContextBuilder().build({ store, budget: { maxChars: 500 } });

    expect(b.budget.usedChars).toBeLessThanOrEqual(500);
    expect(b.budget.usedElements).toBeGreaterThan(0);
    expect(b.budget.usedElements).toBeLessThan(6);
    expect(b.budget.droppedElements).toBe(6 - b.budget.usedElements);
  });

  it('裁掉的东西不会从 nearby / tree / textDigest 漏出来', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);

    const b = createContextBuilder().build({ store, budget: { maxElements: 1, strategy: ['selected'] } });

    expect(collectIds(b.tree.roots)).toEqual(['s1']);
    expect(b.nearby.items).toEqual([]);
    expect(b.connectors).toEqual([]);
    expect(b.summary.textDigest).toContain('开始');
    expect(b.summary.textDigest).not.toContain('凭证有效');
  });

  it('进入预算的连线会带在 context.connectors 里（含 id 与标签）', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });
    expect(b.connectors).toEqual([
      { id: 'c1', from: 's1', to: 's2', label: '' },
      { id: 'c2', from: 's2', to: 's3', label: '是' },
    ]);
  });
});

/* ========================================================== 纯函数约定 ==== */

describe('createContextBuilder · 纯函数与快照', () => {
  it('build 不改动 store 的任何状态', () => {
    const store = fixtureStore();
    store.setSelection(['s1']);
    const docBefore = JSON.stringify(store.getDoc());
    const historyBefore = store.getHistory().length;

    createContextBuilder().build({ store, query: '锁定' });

    expect(JSON.stringify(store.getDoc())).toBe(docBefore);
    expect(store.getHistory()).toHaveLength(historyBefore);
    expect(store.getSelection()).toEqual(['s1']);
  });

  it('同一个 store 连调两次结果一样', () => {
    const builder = createContextBuilder();
    const store = fixtureStore();
    store.setSelection(['s1']);

    expect(JSON.stringify(builder.build({ store }))).toBe(JSON.stringify(builder.build({ store })));
  });

  it('拿到手的 context 是快照，之后改画布不会改它', () => {
    const store = fixtureStore();
    const b = createContextBuilder().build({ store });
    const before = JSON.stringify(b.summary);

    store.createElements([{ type: 'note', x: 0, y: 0, text: '新节点' }]);

    expect(JSON.stringify(b.summary)).toBe(before);
  });

  it('build 返回值严格满足 CanvasContext 的字段，一个不多一个不少', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    expect(Object.keys(b).sort()).toEqual([
      'analysis',
      'budget',
      'connectors',
      'nearby',
      'selected',
      'summary',
      'tree',
      'visibleBounds',
    ]);
  });

  it('默认按保守的屏幕尺寸估算可见区域', () => {
    const b = createContextBuilder().build({ store: fixtureStore() });

    // 界面还没告诉我们窗口多大之前，用 DEFAULT_CANVAS_SIZE 兜着。
    expect(b.visibleBounds).toEqual({ x: 0, y: 0, width: DEFAULT_CANVAS_SIZE.width, height: DEFAULT_CANVAS_SIZE.height });
  });

  it('setCanvasSize 之后可见区域跟着变，并且算上缩放', () => {
    const builder = createContextBuilder();
    builder.setCanvasSize({ width: 900, height: 500 });
    const store = fixtureStore();
    store.setViewport({ x: 100, y: 50, zoom: 2 });

    expect(builder.build({ store }).visibleBounds).toEqual({ x: 100, y: 50, width: 450, height: 250 });
  });

  it('屏幕尺寸是垃圾（0 / 负数 / NaN）时不动上次的值', () => {
    const builder = createContextBuilder();
    builder.setCanvasSize({ width: 800, height: 600 });
    builder.setCanvasSize({ width: 0, height: 0 });
    builder.setCanvasSize({ width: Number.NaN, height: 100 });

    // 窗口最小化时 clientWidth 会是 0，那不该把「可见区域」缩成一条线。
    expect(builder.build({ store: fixtureStore() }).visibleBounds).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });
});

/* ==================================================== 体检结论（P1 ⭐️4）==== */

describe('ContextBuilder · 体检结论', () => {
  it('上下文里直接带着结论，模型不用先调工具就能知道画布有什么毛病', () => {
    const ctx = createContextBuilder().build({ store: fixtureStore() });
    expect(ctx.analysis).toBeDefined();
    // 夹具里只有 n1（便签）是 0 度 —— 便签当说明贴很正常，不该算成问题。
    const iso = ctx.analysis!.findings.filter((f) => f.kind === 'isolated');
    expect(iso).toHaveLength(0);
  });

  it('统计数字覆盖整张画布，不是裁剪之后的那部分', () => {
    const store = fixtureStore();
    const ctx = createContextBuilder().build({ store, budget: { maxElements: 1, maxChars: 80 } });
    // 预算把列出来的元素砍到 1 个左右，但体检看的是全画布。
    expect(ctx.summary.elementCount).toBe(7);
    expect(ctx.analysis!.stats.elementCount).toBe(7);
    expect(ctx.analysis!.stats.connectorCount).toBe(2);
  });

  it('画布被改过之后结论跟着变 —— 不是建一次就冻住', () => {
    const store = createCanvasStore({
      doc: docWith([shapeEl('s1', 1, 0, 0, '起点'), shapeEl('s2', 2, 0, 200, '终点')]),
    });
    const builder = createContextBuilder();
    expect(builder.build({ store }).analysis!.findings).toHaveLength(1);

    // 把两个孤立的图形接起来，问题就该消失 —— 体检读的是当下的画布。
    store.createElements([{ type: 'connector', from: { id: 's1' }, to: { id: 's2' } }], 'user');
    expect(builder.build({ store }).analysis!.findings).toEqual([]);
    expect(builder.build({ store }).analysis!.stats.isolatedCount).toBe(0);
  });

  it('空画布也有一份空报告，不是 undefined', () => {
    const store = createCanvasStore({ doc: docWith([]) });
    const ctx = createContextBuilder().build({ store });
    expect(ctx.analysis).toEqual({
      findings: [],
      stats: { elementCount: 0, geometricCount: 0, connectorCount: 0, isolatedCount: 0 },
    });
  });
});

describe('tree · 嵌套的框要挂到最里面那个容器上', () => {
  it('大框包小框包方块：方块跟着最小的那个走', () => {
    // 曾经按「先遇到谁就认谁」挂，方块会挂到最外面那个大框上，
    // 树的层级跟眼睛看到的差一层，模型就会把该放进小框的改动放到大框上。
    const big = shapeEl('big', 1, 0, 0, '外框', 600, 400);
    const mid = shapeEl('mid', 2, 100, 80, '内框', 300, 200);
    const leaf = shapeEl('leaf', 3, 150, 120, '方块', 120, 60);
    const store = storeWith([big, mid, leaf]);

    const b = createContextBuilder().build({ store });

    expect(b.tree.roots.map((r) => r.element.id)).toEqual(['big']);
    const midNode = b.tree.roots[0]!.children.find((c) => c.element.id === 'mid')!;
    expect(midNode.children.map((c) => c.element.id)).toEqual(['leaf']);
  });

  it('一样大的两个框不互为父子 —— 否则树会绕成环', () => {
    const a = shapeEl('a', 1, 0, 0, '甲', 200, 100);
    const b = shapeEl('b', 2, 0, 0, '乙', 200, 100);
    const store = storeWith([a, b]);

    const built = createContextBuilder().build({ store });

    expect(built.tree.hasCycle).toBe(false);
    expect(built.tree.roots.map((r) => r.element.id).sort()).toEqual(['a', 'b']);
  });
});
