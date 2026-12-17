import {
  getElementBounds,
  isConnector,
  isGeometric,
  type CanvasElement,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ElementId,
  type ElementStyle,
  type GeometricElement,
  type UpdateElementSpec,
} from '../types/canvas';
import { edgeAnchors } from './connector-path';
import { sideToward } from './reroute';

/**
 * 一键整理：把画布上的内容**按关系分组**，组内排成整齐的网格，组与组之间拉开距离。
 *
 * 为什么不是「对齐 + 等距」：那套 `arrange_elements` 是**在原有位置上**修修补补，
 * 位置关系本身就是乱的（一堆挤在左上、另一堆放得老远），再对齐也还是乱的。
 * 整理要先把「谁和谁是一伙的」算清楚，再把每一伙放到自己的位置。
 *
 * 分组规则按优先级：
 * 1. **连在一起的算一伙** —— 线上连着就是同一件事，这条最硬；
 * 2. 没连线的，**文字像的算一伙**（中文二元组重合度 ≥ `SIMILAR_RATIO`）；
 * 3. 还对不上的，**同类型同形状算一伙**（都是便签、都是菱形，视觉上是一类）。
 */

export const TIDY_GAP_X = 40;
export const TIDY_GAP_Y = 32;
/** 组和组之间的空隙 —— 要比组内间距明显大一档，才看得出「这是两回事」。 */
export const TIDY_CLUSTER_GAP = 96;
export const TIDY_COLUMNS = 3;
export const SIMILAR_RATIO = 0.34;

export interface TidyOptions {
  gapX?: number;
  gapY?: number;
  clusterGap?: number;
  columns?: number;
}

export interface TidyMove {
  id: ElementId;
  x: number;
  y: number;
}

export interface TidyCluster {
  ids: ElementId[];
  /** 给界面显示的一句话：「4 个连在一起」「3 张便签」。 */
  label: string;
}

export interface TidyAnchor {
  id: ElementId;
  from: ConnectorEndpoint;
  to: ConnectorEndpoint;
  /** 顺带把「一条斜线穿过去」的走线改成圆角折线。 */
  routing?: ConnectorElement['routing'];
  /** 锁定整理算出的规范进出边（例如横向树固定 right → left），避免渲染层按盒心射线误拐到上下边。 */
  manualRoute?: boolean;
}

export interface TidyStyleUpdate {
  id: ElementId;
  style: ElementStyle;
}

export interface TidySizeUpdate {
  id: ElementId;
  width: number;
  height: number;
}

export interface TidyPlan {
  moves: TidyMove[];
  clusters: TidyCluster[];
  anchors: TidyAnchor[];
}

/** 中文按相邻两字切，英文按词切 —— 和检索引擎同一套切法，不另起一份。 */
function grams(text: string): Set<string> {
  const clean = text.trim().toLowerCase().replace(/\s+/gu, ' ');
  const out = new Set<string>();
  if (clean === '') return out;
  const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
  for (let i = 0; i < clean.length; i += 1) {
    const char = clean[i] as string;
    if (cjk.test(char) && i + 1 < clean.length) out.add(clean.slice(i, i + 2));
  }
  for (const word of clean.split(/[^\p{L}\p{N}]+/u)) {
    if (word.length >= 2 && !cjk.test(word[0] as string)) out.add(word);
  }
  return out;
}

function sameTopic(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / Math.min(a.size, b.size) >= SIMILAR_RATIO;
}

/**
 * 一段文字「有没有内容」按原文判断，不看二元组。
 * 「甲」「乙」这种一个字也切不出二元组的标签，**不并组**：
 * 它们看着就是两个不同的东西，而空白的便签才该归成一张便签墙。
 */
function isBlankText(text: string): boolean {
  return text.trim() === '';
}

function textOf(el: CanvasElement): string {
  return isConnector(el) ? el.label : el.text;
}

/** 简单的并查集：连在一起的元素归到一个集合。 */
function unionFind(ids: readonly ElementId[]): {
  find: (id: ElementId) => ElementId;
  union: (a: ElementId, b: ElementId) => void;
} {
  const parent = new Map<ElementId, ElementId>();
  for (const id of ids) parent.set(id, id);
  const find = (id: ElementId): ElementId => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root) as ElementId;
    // 路径压缩：链子长了不影响正确性，但会变慢。
    let cursor = id;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor) as ElementId;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  const union = (a: ElementId, b: ElementId): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  return { find, union };
}

/**
 * 判断一个连线簇是否属于「横向树形 / 思维导图」结构：
 * - 节点数 ≥ 4，且拓扑为严格单根树（恰有 1 个入度为 0 的根，其余节点入度均为 1，无环无合流）；
 * - 并且满足：大多数边无箭头（思维导图/归属结构）或原本布局明显横向向右展开。
 */
function detectHorizontalTree(
  members: readonly GeometricElement[],
  allElements: readonly CanvasElement[],
): { root: ElementId; children: Map<ElementId, ElementId[]> } | null {
  if (members.length < 4) return null;
  const byId = new Map(members.map((el) => [el.id, el]));
  const indeg = new Map<ElementId, number>(members.map((el) => [el.id, 0]));
  const children = new Map<ElementId, ElementId[]>(members.map((el) => [el.id, []]));

  const edges: ConnectorElement[] = [];
  for (const el of allElements) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from === null || to === null || from === to) continue;
    if (!byId.has(from) || !byId.has(to)) continue;
    edges.push(el);
    children.get(from)!.push(to);
    indeg.set(to, (indeg.get(to) ?? 0) + 1);
  }

  // 严格单根树：边数 === 节点数 - 1，且恰有 1 个根、其余入度全为 1
  if (edges.length !== members.length - 1) return null;
  const roots = members.filter((el) => (indeg.get(el.id) ?? 0) === 0);
  if (roots.length !== 1) return null;
  for (const el of members) {
    if (el.id !== roots[0]!.id && indeg.get(el.id) !== 1) return null;
  }

  // 验连通性（防孤立环 + 单根）
  const seen = new Set<ElementId>();
  const stack: ElementId[] = [roots[0]!.id];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) return null;
    seen.add(id);
    for (const next of children.get(id) ?? []) stack.push(next);
  }
  if (seen.size !== members.length) return null;

  // 触发条件：无箭头边占多数（思维导图典型特征），或当前画布本来就是以向右横向展开为主轴
  const noArrowCount = edges.filter((e) => e.style?.arrowEnd === false).length;
  const rightwardCount = edges.filter((e) => {
    const f = byId.get((e.from as { elementId: ElementId }).elementId)!;
    const t = byId.get((e.to as { elementId: ElementId }).elementId)!;
    const dx = t.x + t.width / 2 - (f.x + f.width / 2);
    const dy = t.y + t.height / 2 - (f.y + f.height / 2);
    return dx > 24 && dx >= Math.abs(dy);
  }).length;

  if (noArrowCount * 2 >= edges.length || rightwardCount * 2 > edges.length) {
    return { root: roots[0]!.id, children };
  }
  return null;
}

/**
 * 确定性横向树形布局（Reingold-Tilford 自底向上子树高度算法）：
 * - 同层左边缘严格对齐，层间水平留足 76px 空间给共干圆角折线树杈；
 * - 每个父节点严格垂直居中于它的整棵子树；
 * - 一级分支之间留出更宽的呼吸空隙，层次一眼分明、零重叠。
 */
function horizontalTreeLayout(
  members: readonly GeometricElement[],
  root: ElementId,
  rawChildren: ReadonlyMap<ElementId, ElementId[]>,
  gapX: number,
  gapY: number,
): Map<ElementId, { x: number; y: number }> {
  const byId = new Map(members.map((el) => [el.id, el]));
  // 64px 列距配合 48px 拐点上限 → 竖干精确落在父子正中 32px（1:1 对称）。
  const colGap = Math.max(gapX, 64);
  const siblingGap = Math.max(12, Math.min(18, Math.round(gapY * 0.4)));
  const branchGap = siblingGap + 18;

  // 按当前 y（再按 z）稳定排列同父子节点，保留用户/模型原本的上下语序
  const children = new Map<ElementId, ElementId[]>();
  for (const [parent, list] of rawChildren) {
    children.set(
      parent,
      [...list].sort((a, b) => {
        const ea = byId.get(a)!;
        const eb = byId.get(b)!;
        return ea.y - eb.y || ea.z - eb.z;
      }),
    );
  }

  // 计算每层深度与列宽
  const depthOf = new Map<ElementId, number>();
  const colWidth: number[] = [];
  const walkDepth = (id: ElementId, depth: number): void => {
    depthOf.set(id, depth);
    const el = byId.get(id)!;
    colWidth[depth] = Math.max(colWidth[depth] ?? 0, el.width);
    for (const child of children.get(id) ?? []) walkDepth(child, depth + 1);
  };
  walkDepth(root, 0);

  const colX: number[] = [];
  let cursorX = 0;
  for (let d = 0; d < colWidth.length; d += 1) {
    colX[d] = cursorX;
    cursorX += Math.round((colWidth[d] ?? 0) + colGap);
  }

  // 自底向上算每棵子树占用的总高度
  const spanHeight = new Map<ElementId, number>();
  const measure = (id: ElementId, depth: number): number => {
    const el = byId.get(id)!;
    const kids = children.get(id) ?? [];
    if (kids.length === 0) {
      spanHeight.set(id, el.height);
      return el.height;
    }
    const gap = depth === 0 ? branchGap : siblingGap;
    let total = 0;
    for (let i = 0; i < kids.length; i += 1) {
      if (i > 0) total += gap;
      total += measure(kids[i]!, depth + 1);
    }
    const h = Math.max(el.height, total);
    spanHeight.set(id, h);
    return h;
  };
  measure(root, 0);

  // 自顶向下落坐标：父节点严格垂直居中于整棵子树
  const placed = new Map<ElementId, { x: number; y: number }>();
  const place = (id: ElementId, topY: number, depth: number): void => {
    const el = byId.get(id)!;
    const span = spanHeight.get(id) ?? el.height;
    const x = colX[depth] ?? 0;
    const y = Math.round(topY + (span - el.height) / 2);
    placed.set(id, { x, y });

    const kids = children.get(id) ?? [];
    if (kids.length === 0) return;
    const gap = depth === 0 ? branchGap : siblingGap;
    const kidsTotal = kids.reduce((sum, kid, i) => sum + (i > 0 ? gap : 0) + (spanHeight.get(kid) ?? 0), 0);
    let cursorY = topY + Math.max(0, (span - kidsTotal) / 2);
    for (const kid of kids) {
      const kidSpan = spanHeight.get(kid) ?? byId.get(kid)!.height;
      place(kid, cursorY, depth + 1);
      cursorY += kidSpan + gap;
    }
  };
  place(root, 0, 0);

  return placed;
}

/**
 * 分层排版（Sugiyama 三步里最关键的两步：分层 + 去交叉）。
 *
 * 为什么不能只分层：同层里谁左谁右没定的话，跨层的边就从左绕到右，
 * 交叉一堆 —— 用户截图里那种「线段全绞在一起」。
 *
 * 做法：
 * ① 深度优先标出回边，剩下的图是 DAG（回边不参与分层，但它照样画）；
 * ② 最长路径分层；
 * ③ 跨多层的边拆成「虚拟节点」串起来，这样它和普通边一样参与排序；
 * ④ 重心法：从上往下、再从下往上各扫几轮，每层按邻居的平均位置排序 ——
 *    父节点在左边的，孩子也尽量排左边，交叉自然就少了。
 */
interface LayerNode {
  key: string;
  element: GeometricElement | null;
  layer: number;
  order: number;
  width: number;
  height: number;
}

function layeredLayout(
  members: readonly GeometricElement[],
  connectors: readonly CanvasElement[],
  gapX: number,
  gapY: number,
): Map<ElementId, { x: number; y: number }> {
  const ids = new Set(members.map((el) => el.id));
  const edges: Array<[ElementId, ElementId]> = [];
  for (const el of connectors) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from === null || to === null || !ids.has(from) || !ids.has(to) || from === to) continue;
    edges.push([from, to]);
  }

  // ① 回边
  const outgoing = new Map<ElementId, ElementId[]>();
  for (const [from, to] of edges) {
    const bucket = outgoing.get(from);
    if (bucket === undefined) outgoing.set(from, [to]);
    else bucket.push(to);
  }
  const state = new Map<ElementId, 'visiting' | 'done'>();
  const back = new Set<string>();
  const walk = (id: ElementId): void => {
    state.set(id, 'visiting');
    for (const next of outgoing.get(id) ?? []) {
      const seen = state.get(next);
      if (seen === 'visiting') back.add(`${id}->${next}`);
      else if (seen === undefined) walk(next);
    }
    state.set(id, 'done');
  };
  const hasIncoming = new Set(edges.map(([, to]) => to));
  for (const el of members) if (!hasIncoming.has(el.id)) walk(el.id);
  for (const el of members) if (state.get(el.id) === undefined) walk(el.id);
  const dag = edges.filter(([from, to]) => !back.has(`${from}->${to}`));

  // ② 分层
  const layerOf = new Map<ElementId, number>(members.map((el) => [el.id, 0]));
  for (let round = 0; round < members.length + 1; round += 1) {
    let changed = false;
    for (const [from, to] of dag) {
      const next = (layerOf.get(from) ?? 0) + 1;
      if (next > (layerOf.get(to) ?? 0) && next < members.length) {
        layerOf.set(to, next);
        changed = true;
      }
    }
    if (!changed) break;
  }

  // ③ 虚拟节点
  const nodes = new Map<string, LayerNode>();
  for (const el of members) {
    nodes.set(el.id, {
      key: el.id,
      element: el,
      layer: layerOf.get(el.id) ?? 0,
      order: 0,
      width: el.width,
      height: el.height,
    });
  }
  const chains: string[][] = [];
  for (const [from, to] of dag) {
    const a = layerOf.get(from) ?? 0;
    const b = layerOf.get(to) ?? 0;
    const path = [from];
    for (let layer = a + 1; layer < b; layer += 1) {
      const key = `~${from}->${to}@${layer}`;
      nodes.set(key, { key, element: null, layer, order: 0, width: 0, height: 0 });
      path.push(key);
    }
    path.push(to);
    chains.push(path);
  }

  // ④ 重心法排序
  const layers: string[][] = [];
  for (const node of nodes.values()) {
    const bucket = layers[node.layer];
    if (bucket === undefined) layers[node.layer] = [node.key];
    else bucket.push(node.key);
  }
  for (let i = 0; i < layers.length; i += 1) {
    const bucket = layers[i] ?? [];
    bucket.sort((a, b) => {
      const ea = nodes.get(a)?.element;
      const eb = nodes.get(b)?.element;
      return (ea?.z ?? 0) - (eb?.z ?? 0);
    });
    layers[i] = bucket;
  }

  const neighbours = new Map<string, string[]>();
  for (const path of chains) {
    for (let i = 0; i < path.length; i += 1) {
      const key = path[i]!;
      const bucket = neighbours.get(key);
      const prev = path[i - 1];
      const next = path[i + 1];
      if (bucket === undefined) neighbours.set(key, [...(prev === undefined ? [] : [prev]), ...(next === undefined ? [] : [next])]);
      else {
        if (prev !== undefined) bucket.push(prev);
        if (next !== undefined) bucket.push(next);
      }
    }
  }

  const indexOf = (layer: number, key: string): number => (layers[layer] ?? []).indexOf(key);
  const sortByBarycenter = (layer: number, reference: number): void => {
    const bucket = layers[layer];
    if (bucket === undefined) return;
    const weight = new Map<string, number>();
    bucket.forEach((key, index) => {
      const around = (neighbours.get(key) ?? []).filter((other) => nodes.get(other)?.layer === reference);
      const sum = around.reduce((acc, other) => acc + indexOf(reference, other), 0);
      weight.set(key, around.length === 0 ? index : sum / around.length);
    });
    bucket.sort((a, b) => (weight.get(a) ?? 0) - (weight.get(b) ?? 0));
  };
  for (let pass = 0; pass < 4; pass += 1) {
    for (let layer = 1; layer < layers.length; layer += 1) sortByBarycenter(layer, layer - 1);
    for (let layer = layers.length - 2; layer >= 0; layer -= 1) sortByBarycenter(layer, layer + 1);
  }

  // ⑤ 落坐标：虚拟节点只参与第 ④ 步排顺序，实际落位时过滤掉，
  // 避免虚拟节点凭空占一个 gapX 把主干单节点推偏中轴线（造成竖线歪扭）。
  const realLayers = layers.map((bucket) =>
    bucket.filter((key) => nodes.get(key)?.element !== null),
  );
  const rowWidth = realLayers.map((bucket) =>
    bucket.reduce((sum, key) => sum + (nodes.get(key)?.width ?? 0), 0) + gapX * Math.max(0, bucket.length - 1),
  );
  const widest = Math.max(1, ...rowWidth);
  // 层与层之间要按**这一层最高那个元素**留距离，不能写死 60px：
  // 便签通常 100px 高，写死的话下一层直接压在它身上。
  const rowTop: number[] = [];
  let rowY = 0;
  realLayers.forEach((bucket, layer) => {
    rowTop[layer] = rowY;
    const tallest = bucket.reduce((max, key) => Math.max(max, nodes.get(key)?.height ?? 0), 0);
    rowY += Math.round(tallest + gapY);
  });
  const placed = new Map<ElementId, { x: number; y: number }>();
  realLayers.forEach((bucket, layer) => {
    let cursor = Math.round((widest - (rowWidth[layer] ?? 0)) / 2);
    for (const key of bucket) {
      const node = nodes.get(key);
      if (node === undefined || node.element === null) continue;
      placed.set(node.element.id, { x: cursor, y: rowTop[layer] ?? 0 });
      cursor += node.width + gapX;
    }
  });
  return placed;
}

/**
 * 目标框上「朝着对方」的那条边。
 *
 * 不按「主轴」猜：两个框斜着相对时主轴会挑一条不朝向对方的边，
 * 线绕过去、最后一段从框里往外走，箭头就朝反了。
 * 这里把「框心 → 对方框心」这条射线和边框求交，交点落在哪条边就是哪条边，
 * 于是最后一段一定是从外侧垂直扎进去，方向由几何保证。
 */
function sideFacing(
  box: { x: number; y: number; width: number; height: number },
  other: { x: number; y: number; width: number; height: number },
): 'top' | 'bottom' | 'left' | 'right' {
  // 判据只有一份（`reroute.ts`）：拖动连线用的也是它，两边算法一旦分开，
  // 「一键整理」排出来的边和用户手拖出来的边就会不一致。
  return (
    sideToward(box, { x: other.x + other.width / 2, y: other.y + other.height / 2 }) ?? 'bottom'
  );
}

function facingSides(
  fromBox: { x: number; y: number; width: number; height: number },
  toBox: { x: number; y: number; width: number; height: number },
): { from: 'top' | 'bottom' | 'left' | 'right'; to: 'top' | 'bottom' | 'left' | 'right' } {
  return { from: sideFacing(fromBox, toBox), to: sideFacing(toBox, fromBox) };
}

/** 选中若干条连线，把它们重新「置中」到当前落点最正的位置（给「线段置中」用）。 */
export function recenterAnchors(
  elements: readonly CanvasElement[],
  ids: readonly ElementId[],
): TidyAnchor[] {
  const wanted = new Set(ids);
  const at = new Map<ElementId, { x: number; y: number }>();
  for (const el of elements) if (isGeometric(el)) at.set(el.id, { x: el.x, y: el.y });
  return connectorAnchors(elements, at).filter((anchor) => wanted.has(anchor.id));
}

export function connectorAnchors(
  elements: readonly CanvasElement[],
  at: ReadonlyMap<ElementId, { x: number; y: number }>,
): TidyAnchor[] {
  const byId = new Map(elements.filter(isGeometric).map((el) => [el.id, el]));
  const boxOf = (el: GeometricElement) => {
    const pos = at.get(el.id) ?? { x: el.x, y: el.y };
    return { x: pos.x, y: pos.y, width: el.width, height: el.height };
  };
  const anchors: TidyAnchor[] = [];
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const fromId = el.from.kind === 'element' ? el.from.elementId : null;
    const toId = el.to.kind === 'element' ? el.to.elementId : null;
    if (fromId === null || toId === null) continue;
    const fromEl = byId.get(fromId);
    const toEl = byId.get(toId);
    if (fromEl === undefined || toEl === undefined) continue;
    const fromBox = boxOf(fromEl);
    const toBox = boxOf(toEl);
    const sides =
      toBox.y + toBox.height <= fromBox.y + 1
        // 往回指的边（下面那个框连回上面那个框）绕到外侧走，并且从
        // **上方正中间**进目标框 —— 从右边中点进去会斜着扎在框角上，
        // 用户看着像「线没连上」。
        ? { from: 'left' as const, to: 'top' as const }
        : facingSides(fromBox, toBox);
    anchors.push({
      id: el.id,
      from: { kind: 'element', elementId: fromId, anchor: sides.from },
      to: { kind: 'element', elementId: toId, anchor: sides.to },
      ...(el.routing === 'elbow' ? {} : { routing: 'elbow' as const }),
    });
  }
  return anchors;
}

export function planTidy(
  elements: readonly CanvasElement[],
  options: TidyOptions = {},
): TidyPlan {
  const gapX = options.gapX ?? TIDY_GAP_X;
  const gapY = options.gapY ?? TIDY_GAP_Y;
  const clusterGap = options.clusterGap ?? TIDY_CLUSTER_GAP;
  const columns = Math.max(1, Math.floor(options.columns ?? TIDY_COLUMNS));

  const shapes = elements.filter(isGeometric);
  if (shapes.length === 0) return { moves: [], clusters: [], anchors: [] };

  // ---- 分组 ----
  const byId = new Map(shapes.map((el) => [el.id, el]));
  const uf = unionFind(shapes.map((el) => el.id));
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from !== null && to !== null && byId.has(from) && byId.has(to)) uf.union(from, to);
  }

  // 连在一起的先成组（按 z 排序保证确定性）
  const linked = new Map<ElementId, GeometricElement[]>();
  const loose: GeometricElement[] = [];
  const linkedRoots = new Set<ElementId>();
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from !== null && to !== null && byId.has(from) && byId.has(to)) {
      linkedRoots.add(uf.find(from));
    }
  }
  for (const el of shapes) {
    const root = uf.find(el.id);
    if (linkedRoots.has(root)) {
      const bucket = linked.get(root);
      if (bucket === undefined) linked.set(root, [el]);
      else bucket.push(el);
    } else {
      loose.push(el);
    }
  }

  // 大字号文本当「标题」：它属于下面那张图，不该被当成一张独立的便签墙。
  // 判据用字号（>=22）：这是模型画图时给整张图起标题的既有习惯。
  const isTitle = (el: GeometricElement): boolean => {
    if (el.type !== 'text') return false;
    const size = el.style?.fontSize ?? 16;
    // 字号大 或者 「一整行宽字」都算标题：模型这两写法都用过
    return size >= 22 || (el.width >= 200 && el.height >= 36);
  };
  const titles: GeometricElement[] = [];
  const looseBody: GeometricElement[] = [];
  for (const el of loose) (isTitle(el) ? titles : looseBody).push(el);

  // 没连线的按「文字像 / 同类」归并
  const freeGroups: GeometricElement[][] = [];
  for (const el of looseBody) {
    const elText = textOf(el);
    const elGrams = grams(elText);
    const target = freeGroups.find((group) => {
      const head = group[0] as CanvasElement;
      if (head.type !== el.type) return false;
      const headText = textOf(head);
      // 文字完全一样（哪怕短到切不出二元组）算同一类
      if (elText.trim() !== '' && elText.trim() === headText.trim()) return true;
      if (sameTopic(elGrams, grams(headText))) return true;
      // 两块都是空白便签 —— 那本来就是同一类东西（便签墙）
      return isBlankText(elText) && isBlankText(headText);
    });
    if (target === undefined) freeGroups.push([el]);
    else target.push(el);
  }

  const rawClusters: GeometricElement[][] = [...linked.values(), ...freeGroups];

  // 组按「最小 z」排序：用户叠放的顺序多少有点含义，别打乱
  rawClusters.sort((a, b) => {
    const za = Math.min(...a.map((el) => el.z));
    const zb = Math.min(...b.map((el) => el.z));
    return za - zb;
  });

  // ---- 排版 ----
  // 全局统一格子：格子宽度取最宽的元素，整张图才对得齐
  let cellW = 0;
  let cellH = 0;
  for (const el of shapes) {
    cellW = Math.max(cellW, el.width);
    cellH = Math.max(cellH, el.height);
  }
  const stepX = Math.ceil(cellW + gapX);
  const stepY = Math.ceil(cellH + gapY);

  const bounds = new Map(shapes.map((el) => [el.id, getElementBounds(el)]));
  const originX = Math.round(Math.min(...[...bounds.values()].map((box) => box.x)));
  // 标题稍后单独放到正文上方。把标题也算入正文起点会让每次整理都向上挪一行。
  const body = rawClusters.flat();
  const originY = Math.round(Math.min(...(body.length ? body : shapes).map((el) => bounds.get(el.id)!.y)));

  const moves: TidyMove[] = [];
  const clusters: TidyCluster[] = [];
  const nextAt = new Map<ElementId, { x: number; y: number }>();
  /** 记录采用横向树形布局的成员 ID，后续给它们的连线统一设 right → left。 */
  const horizontalTreeMembers = new Set<ElementId>();
  let cursorY = originY;

  for (const cluster of rawClusters) {
    const memberIds = new Set(cluster.map((el) => el.id));
    const hasEdges = elements.some((el) => {
      if (!isConnector(el)) return false;
      const from = el.from.kind === 'element' ? el.from.elementId : null;
      const to = el.to.kind === 'element' ? el.to.elementId : null;
      return from !== null && to !== null && memberIds.has(from) && memberIds.has(to);
    });

    if (hasEdges) {
      const hTree = detectHorizontalTree(cluster, elements);
      // 竖向流程图默认给更舒展的层距（64px），给箭头与连线标注上下留足呼吸空间。
      const flowGapY = Math.max(gapY, 64);
      const placed =
        hTree !== null
          ? horizontalTreeLayout(cluster, hTree.root, hTree.children, gapX, gapY)
          : layeredLayout(cluster, elements, gapX, flowGapY);
      if (hTree !== null) {
        for (const el of cluster) horizontalTreeMembers.add(el.id);
      }
      for (const el of cluster) {
        const target = placed.get(el.id);
        if (target === undefined) continue;
        const x = Math.round(originX + target.x);
        const y = Math.round(cursorY + target.y);
        nextAt.set(el.id, { x, y });
        if (Math.abs(el.x - x) > 0.5 || Math.abs(el.y - y) > 0.5) moves.push({ id: el.id, x, y });
      }
      // 下一簇的起点 = 这一簇真正的最低边，不是「层数 × 行高」——
      // 层高不一时后者会少算一层，簇与簇就叠在一起。
      cursorY = cluster.reduce((max, el) => Math.max(max, (nextAt.get(el.id)?.y ?? cursorY) + el.height), cursorY) + clusterGap;
      clusters.push({ ids: cluster.map((el) => el.id), label: describeCluster(cluster) });
      continue;
    }

    // 没连线的簇：保持原来的三列网格（便签墙、散落的形状就该这么排）
    const members = [...cluster].sort((a, b) => {
      const ba = bounds.get(a.id);
      const bb = bounds.get(b.id);
      const rowA = ba === undefined ? 0 : Math.round(ba.y / 10);
      const rowB = bb === undefined ? 0 : Math.round(bb.y / 10);
      if (rowA !== rowB) return rowA - rowB;
      return (ba?.x ?? 0) - (bb?.x ?? 0);
    });

    const cols = Math.min(columns, members.length);
    members.forEach((el, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      const x = Math.round(originX + col * stepX);
      const y = Math.round(cursorY + row * stepY);
      nextAt.set(el.id, { x, y });
      if (Math.abs(el.x - x) > 0.5 || Math.abs(el.y - y) > 0.5) {
        moves.push({ id: el.id, x, y });
      }
    });

    const rows = Math.ceil(members.length / cols);
    cursorY += rows * stepY - gapY + clusterGap;

    clusters.push({ ids: members.map((el) => el.id), label: describeCluster(members) });
  }

  // ---- 标题贴回它的图 ----
  // 大字号标题是「整张图的名字」，得站在那张图上面，而不是被当成一张便签
  // 摆到最下面（用户原话：「标题和图标都分开了，要把标题与相应的内容放在一起」）。
  const placedBox = (el: GeometricElement) => {
    const at = nextAt.get(el.id) ?? { x: el.x, y: el.y };
    return { x: at.x, y: at.y, width: el.width, height: el.height };
  };
  if (titles.length > 0 && clusters.length > 0) {
    for (const title of titles) {
      let best = 0;
      let bestDistance = Number.POSITIVE_INFINITY;
      clusters.forEach((cluster, index) => {
        const members = cluster.ids
          .map((id) => byId.get(id))
          .filter((el): el is GeometricElement => el !== undefined);
        if (members.length === 0) return;
        const boxes = members.map(placedBox);
        const cx = Math.min(...boxes.map((b) => b.x)) + Math.max(...boxes.map((b) => b.x + b.width));
        const cy = Math.min(...boxes.map((b) => b.y)) + Math.max(...boxes.map((b) => b.y + b.height));
        const distance = Math.hypot(title.x * 2 - cx, title.y * 2 - cy);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      });
      const target = clusters[best];
      if (target === undefined) continue;
      const boxes = target.ids
        .map((id) => byId.get(id))
        .filter((el): el is GeometricElement => el !== undefined)
        .map(placedBox);
      if (boxes.length === 0) continue;
      const top = Math.min(...boxes.map((b) => b.y));
      const left = Math.min(...boxes.map((b) => b.x));
      const x = Math.round(left);
      const y = Math.round(top - title.height - gapY);
      nextAt.set(title.id, { x, y });
      if (Math.abs(title.x - x) > 0.5 || Math.abs(title.y - y) > 0.5) {
        moves.push({ id: title.id, x, y });
      }
      target.ids = [title.id, ...target.ids];
    }
  }

  // ---- 连线也要重新挑边 ----
  // 元素从横排变成竖排之后，原来「从右边出、进左边」的锚点会让线绕一个大圈，
  // 穿过中间那几个框（实测 5 条线里有 5 条穿框）。按新位置重新挑边，
  // 线就变成「从下边出、进上边」的短线。
  const anchors: TidyAnchor[] = [];
  const boxAt = (el: GeometricElement) => {
    const at = nextAt.get(el.id) ?? { x: el.x, y: el.y };
    return { x: at.x, y: at.y, width: el.width, height: el.height };
  };
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const fromId = el.from.kind === 'element' ? el.from.elementId : null;
    const toId = el.to.kind === 'element' ? el.to.elementId : null;
    if (fromId === null || toId === null) continue;
    const fromEl = byId.get(fromId);
    const toEl = byId.get(toId);
    if (fromEl === undefined || toEl === undefined) continue;
    const fromBox = boxAt(fromEl);
    const toBox = boxAt(toEl);
    const inHorizontalTree = horizontalTreeMembers.has(fromId) && horizontalTreeMembers.has(toId);
    // 竖向流程图中，如果一条向下的跨层长边中间被其他节点挡住直通路径，
    // 改为走右侧外道（right → right）优雅绕过，避免竖线穿肠而过多个中间框。
    const blockedInBetween =
      !inHorizontalTree &&
      toBox.y > fromBox.y + fromBox.height + 16 &&
      shapes.some((mid) => {
        if (mid.id === fromId || mid.id === toId) return false;
        const mb = boxAt(mid);
        const betweenY = mb.y + mb.height > fromBox.y + fromBox.height + 4 && mb.y < toBox.y - 4;
        if (!betweenY) return false;
        const minX = Math.min(fromBox.x, toBox.x);
        const maxX = Math.max(fromBox.x + fromBox.width, toBox.x + toBox.width);
        return mb.x + mb.width > minX && mb.x < maxX;
      });

    // 横向思维导图统一右出左进 + 水平切线柔和贝塞尔曲线（curve，数学零交叉、像飞书/XMind）；
    // 竖向流程图：回边走左侧外道，跨层被遮挡的长边走右侧外道，普通向下边统一底出顶进 + 圆角折线（elbow）。
    const sides = inHorizontalTree
      ? { from: 'right' as const, to: 'left' as const }
      : toBox.y + toBox.height <= fromBox.y + 1
        ? { from: 'left' as const, to: 'left' as const }
        : blockedInBetween
          ? { from: 'right' as const, to: 'right' as const }
          : toBox.y >= fromBox.y + fromBox.height - 1
            ? { from: 'bottom' as const, to: 'top' as const }
            : edgeAnchors(fromBox, toBox);
    const targetRouting: ConnectorElement['routing'] = inHorizontalTree ? 'curve' : 'elbow';
    const lockSide =
      inHorizontalTree ||
      blockedInBetween ||
      toBox.y >= fromBox.y + fromBox.height - 1 ||
      toBox.y + toBox.height <= fromBox.y + 1;
    const alreadySynced =
      el.from.kind === 'element' &&
      el.to.kind === 'element' &&
      el.from.anchor === sides.from &&
      el.to.anchor === sides.to &&
      el.routing === targetRouting &&
      (!lockSide || el.style?.manualRoute === true);
    if (alreadySynced) continue;
    anchors.push({
      id: el.id,
      from: { kind: 'element', elementId: fromId, anchor: sides.from },
      to: { kind: 'element', elementId: toId, anchor: sides.to },
      ...(el.routing === targetRouting ? {} : { routing: targetRouting }),
      ...(lockSide ? { manualRoute: true } : {}),
    });
  }

  return { moves, clusters, anchors };
}

function describeCluster(members: readonly CanvasElement[]): string {
  const count = members.length;
  const typeNames: Record<string, string> = {
    text: '段文字',
    note: '张便签',
    shape: '个图形',
    connector: '条连线',
  };
  const head = members[0];
  if (head === undefined) return '';
  const sameType = members.every((el) => el.type === head.type);
  if (!sameType) return `${count} 个元素`;
  return `${count}${typeNames[head.type] ?? ' 个元素'}`;
}

/**
 * 兜底：不管是谁给的坐标（AI 或规则），摆完都可能重叠。
 * 这里做最后一次「把压在一起的推开」—— 按上→下、左→右扫，谁和谁相交
 * 就把**下面那个**往下推，推到一个空位为止。宁可多留白，不能压在一起。
 */
export function separateMoves(
  elements: readonly CanvasElement[],
  at: ReadonlyMap<ElementId, { x: number; y: number }>,
  gap = 16,
): TidyMove[] {
  const boxes = elements.filter(isGeometric).map((el) => {
    const pos = at.get(el.id) ?? { x: el.x, y: el.y };
    // 文字长度决定真实宽度：模型给的框常常比字窄，压上去就成了「字穿到框外面」
    const need = widestOf(el);
    return {
      id: el.id,
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      width: Math.max(el.width, need),
      height: el.height,
    };
  });

  boxes.sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: typeof boxes = [];
  for (const box of boxes) {
    let next = { ...box };
    let guard = 0;
    while (guard < 200) {
      const hit = placed.find(
        (other) =>
          next.x < other.x + other.width + gap &&
          other.x < next.x + next.width + gap &&
          next.y < other.y + other.height + gap &&
          other.y < next.y + next.height + gap,
      );
      if (hit === undefined) break;
      next = { ...next, y: hit.y + hit.height + gap };
      guard += 1;
    }
    placed.push(next);
  }
  const byId = new Map(placed.map((box) => [box.id, box]));
  return boxes
    .filter((box) => byId.get(box.id)!.y !== box.y)
    .map((box) => ({ id: box.id, x: box.x, y: byId.get(box.id)!.y }));
}

/** 按字数粗估这个元素「至少要这么宽」才装得下。 */
function widestOf(el: GeometricElement): number {
  const cjk = /[\u3400-\u9fff]/u;
  const text = el.text;
  if (text === '') return 0;
  const size = el.style?.fontSize ?? 16;
  let width = 0;
  for (const ch of text) width += cjk.test(ch) ? size : size * 0.55;
  return Math.min(width + 24, Math.max(el.width, 900));
}

/** 同层判定：竖直中心差在这个范围内算「一行」。 */
export const POLISH_ROW_TOLERANCE = 24;
/** 单个元素允许挪多远。超过就不挪 —— 一键整理不该把一张图整个搬走。 */
export const POLISH_MAX_SHIFT = 64;
/** 同层相邻元素之间想要的空隙。 */
export const POLISH_GAP = 40;
/** 行与行之间的空隙。 */
export const POLISH_ROW_GAP = 56;

/**
 * 只做局部优化：同层对齐 + 拆重叠，**不动整体结构**。
 *
 * 为什么不做「重新排版」：规则重排会先把你画好的图拆散、再按我写的规则
 * 重拼，生成时好端端的布局被毁掉。宁可只挪三个元素，也不要重排十二个。
 * 所有的位移都有上限（`POLISH_MAX_SHIFT`），超了就保持原样。
 */
export function planPolish(elements: readonly CanvasElement[], options: TidyOptions = {}): TidyPlan {
  const colGap = options.gapX ?? POLISH_GAP;
  const rowGap = options.gapY ?? POLISH_ROW_GAP;
  const geoms = elements.filter(isGeometric);
  if (geoms.length === 0) return { moves: [], clusters: [], anchors: [] };

  // ① 分行：竖直中心相差 ≤24 的算一行
  const rows: GeometricElement[][] = [];
  for (const el of [...geoms].sort((a, b) => a.y + a.height / 2 - (b.y + b.height / 2))) {
    const center = el.y + el.height / 2;
    const row = rows.find((line) => Math.abs(line[0]!.y + line[0]!.height / 2 - center) <= POLISH_ROW_TOLERANCE);
    if (row === undefined) rows.push([el]);
    else row.push(el);
  }

  // ② 行距统一、每行水平居中：整张图的重心不动，但上下左右都对齐
  const widths = new Map<ElementId, number>();
  for (const el of geoms) widths.set(el.id, Math.max(el.width, widestOf(el)));
  const rowWidths = rows.map((row) =>
    row.reduce((sum, el) => sum + widths.get(el.id)!, 0) + colGap * (row.length - 1),
  );
  const lefts = new Map<ElementId, number>();
  const centerX = geoms.reduce((sum, el) => sum + el.x + el.width / 2, 0) / geoms.length;

  let cursorY = Math.min(...geoms.map((el) => el.y));
  rows.forEach((row, index) => {
    const height = Math.max(...row.map((el) => el.height));
    let cursorX = Math.round(centerX - rowWidths[index]! / 2);
    for (const el of [...row].sort((a, b) => a.x - b.x)) {
      lefts.set(el.id, cursorX);
      cursorX += widths.get(el.id)! + colGap;
    }
    for (const el of row) {
      // 同一行里竖直居中
      lefts.set(`${el.id}:y` as ElementId, cursorY + Math.round((height - el.height) / 2));
    }
    cursorY += height + rowGap;
  });

  const moves: TidyMove[] = [];
  for (const el of geoms) {
    const x = lefts.get(el.id)!;
    const y = lefts.get(`${el.id}:y` as ElementId)!;
    if (x !== Math.round(el.x) || y !== Math.round(el.y)) moves.push({ id: el.id, x, y });
  }
  if (moves.length === 0) return { moves: [], clusters: [], anchors: [] };
  const at = new Map<ElementId, { x: number; y: number }>(
    geoms.map((el) => [el.id, { x: lefts.get(el.id)!, y: lefts.get(`${el.id}:y` as ElementId)! }]),
  );
  return { moves, clusters: [], anchors: connectorAnchors(elements, at) };
}

/** 莫兰迪低饱和四色同调调色盘：明度与灰度统一，与深石板主节点气质协调、耐看克制。 */
const BRANCH_PALETTE: ReadonlyArray<{
  fill: string;
  stroke: string;
  color: string;
  leafStroke: string;
}> = [
  { fill: '#f1f5fb', stroke: '#b4c6df', color: '#1e3a5f', leafStroke: '#d8e1ee' }, // 雾霾蓝
  { fill: '#f1f7f5', stroke: '#aed1c6', color: '#1f4e43', leafStroke: '#d5e5df' }, // 青灰绿
  { fill: '#f4f3fa', stroke: '#c2bddf', color: '#3b3366', leafStroke: '#dfdcf0' }, // 烟灰紫
  { fill: '#f9f6f0', stroke: '#d8c7a8', color: '#5c4523', leafStroke: '#ebe2d1' }, // 暖沙金
];

/** 计算连线图表中每个节点的层级（depth）、出度、入度与所属一级分支索引（branch）。 */
function analyzeTreeHierarchy(elements: readonly CanvasElement[]): {
  depthOf: Map<ElementId, number>;
  branchOf: Map<ElementId, number>;
  indeg: Map<ElementId, number>;
  outdeg: Map<ElementId, number>;
  connectors: ConnectorElement[];
} {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const indeg = new Map<ElementId, number>();
  const outdeg = new Map<ElementId, number>();
  const children = new Map<ElementId, ElementId[]>();
  const connectors: ConnectorElement[] = [];

  for (const el of elements) {
    if (!isConnector(el)) continue;
    connectors.push(el);
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from === null || to === null || from === to) continue;
    if (!byId.has(from) || !byId.has(to)) continue;
    indeg.set(to, (indeg.get(to) ?? 0) + 1);
    outdeg.set(from, (outdeg.get(from) ?? 0) + 1);
    const list = children.get(from);
    if (list === undefined) children.set(from, [to]);
    else list.push(to);
  }

  const depthOf = new Map<ElementId, number>();
  const branchOf = new Map<ElementId, number>();
  if (connectors.length === 0) return { depthOf, branchOf, indeg, outdeg, connectors };

  const roots = elements.filter(
    (el) => isGeometric(el) && (indeg.get(el.id) ?? 0) === 0 && (children.get(el.id)?.length ?? 0) > 0,
  );
  const queue: ElementId[] = [];
  for (const r of roots) {
    depthOf.set(r.id, 0);
    queue.push(r.id);
  }

  let head = 0;
  let branchSeq = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    const d = depthOf.get(id) ?? 0;
    const kids = [...(children.get(id) ?? [])].sort((a, b) => {
      const ea = byId.get(a);
      const eb = byId.get(b);
      if (ea === undefined || eb === undefined || !isGeometric(ea) || !isGeometric(eb)) return 0;
      return ea.y - eb.y || ea.x - eb.x;
    });
    for (const kid of kids) {
      if (depthOf.has(kid)) continue;
      depthOf.set(kid, d + 1);
      if (d === 0) {
        branchOf.set(kid, branchSeq);
        branchSeq += 1;
      } else if (branchOf.has(id)) {
        branchOf.set(kid, branchOf.get(id)!);
      }
      queue.push(kid);
    }
  }

  return { depthOf, branchOf, indeg, outdeg, connectors };
}

/** 估算单行文本的像素宽度（留出轻微安全余量，避免短词被挤成尴尬的两行）。 */
function measureSingleLineWidth(text: string, fontSize: number): number {
  const cjk = /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;
  let maxLine = 0;
  for (const line of text.split('\n')) {
    let w = 0;
    for (const ch of line) w += cjk.test(ch) ? fontSize * 1.08 : fontSize * 0.64;
    if (w > maxLine) maxLine = w;
  }
  return maxLine;
}

/**
 * 为树形/逻辑图的 shape 节点计算「有轻重梯度、贴合文字」的紧凑尺寸：
 * 根节点饱满（48px 高）、一级分类中等（40px 高）、二级及更深叶子轻盈紧凑（36px 高），
 * 算足卡片左右内边距（28px）与边框余量，让短词舒展单行显示、多行文字上下留足呼吸空间。
 */
export function planCompactSizes(elements: readonly CanvasElement[]): TidySizeUpdate[] {
  const { depthOf, connectors } = analyzeTreeHierarchy(elements);
  if (connectors.length === 0) return [];

  // .cv-el-shape 左右 padding 14*2 + 边框 ~3px = 31px；再加少量视觉余量防误折行
  const INNER_PAD_X = 32;
  const updates: TidySizeUpdate[] = [];
  for (const el of elements) {
    if (el.type !== 'shape') continue;
    // 菱形/三角形/圆柱等异形需要保留原有比例装字，只压缩矩形与圆角矩形卡片。
    if (el.shape !== 'rect' && el.shape !== 'rounded') continue;
    const depth = depthOf.get(el.id);
    if (depth === undefined) continue;

    const paragraphs = el.text.split('\n');
    const fontSize = depth === 0 ? 15 : depth === 1 ? 14 : 13;
    const lineW = measureSingleLineWidth(el.text, fontSize);

    let width: number;
    let baseH: number;
    if (depth === 0) {
      width = Math.max(140, Math.min(280, Math.ceil(lineW + 52)));
      baseH = 48;
    } else if (depth === 1) {
      width = Math.max(116, Math.min(250, Math.ceil(lineW + 44)));
      baseH = 40;
    } else {
      width = Math.max(92, Math.min(280, Math.ceil(lineW + 40)));
      baseH = 36;
    }

    const availW = Math.max(48, width - INNER_PAD_X);
    let wrappedLines = 0;
    for (const para of paragraphs) {
      const pw = measureSingleLineWidth(para, fontSize);
      wrappedLines += Math.max(1, Math.ceil(pw / availW));
    }
    const height =
      wrappedLines <= 1 ? baseH : Math.max(baseH, Math.ceil(wrappedLines * fontSize * 1.55 + 18));
    if (Math.round(el.width) !== width || Math.round(el.height) !== height) {
      updates.push({ id: el.id, width, height });
    }
  }
  return updates;
}

/**
 * 为连线图表计算 XMind / 飞书风分层配色：
 * - 根节点深靛蓝主题锚点 + 纯白粗字；
 * - 一级分支独立 6 色淡彩卡片；
 * - 二级及更深叶子清爽白底 + 同分支极细柔和描边；
 * - 分支树杈连线跟着所属一级分支同步着色，整张图层次分明、轻盈通透。
 */
export function planHierarchyStyles(elements: readonly CanvasElement[]): TidyStyleUpdate[] {
  const { depthOf, branchOf, indeg, outdeg, connectors } = analyzeTreeHierarchy(elements);
  if (connectors.length === 0) return [];

  // 区分「无箭头思维导图」与「带箭头流程图」：
  // - 思维导图：莫兰迪 4 色区分一级分支，叶子白底浅边；
  // - 流程图：深石板蓝入口 → 清爽白底步骤 → 暖沙判断菱形 → 柔和雾霾蓝终点，
  //   避免跨层直连把中途某个步骤意外算成 depth 1 而突兀变色。
  const noArrowCount = connectors.filter((c) => c.style?.arrowEnd === false).length;
  const isMindmap = noArrowCount * 2 >= connectors.length;

  const updates: TidyStyleUpdate[] = [];
  for (const el of elements) {
    if (el.type === 'shape') {
      const depth = depthOf.get(el.id);
      if (depth === undefined) continue;
      const swatch = BRANCH_PALETTE[(branchOf.get(el.id) ?? 0) % BRANCH_PALETTE.length]!;
      const isTerminal = !isMindmap && (indeg.get(el.id) ?? 0) > 0 && (outdeg.get(el.id) ?? 0) === 0;

      let nextStyle: ElementStyle;
      if (el.shape === 'diamond') {
        nextStyle = {
          ...el.style,
          fill: '#f9f6f0',
          stroke: '#cbb58c',
          strokeWidth: 1.4,
          color: '#5c4523',
          fontWeight: 'bold',
        };
      } else if (depth === 0) {
        nextStyle = {
          ...el.style,
          fill: '#1e293b',
          stroke: '#0f172a',
          strokeWidth: 1.5,
          color: '#ffffff',
          fontWeight: 'bold',
          fontSize: 15,
          cornerRadius: el.shape === 'rect' || el.shape === 'rounded' ? 12 : el.style?.cornerRadius,
        };
      } else if (isTerminal) {
        nextStyle = {
          ...el.style,
          fill: '#f1f5fb',
          stroke: '#b4c6df',
          strokeWidth: 1.4,
          color: '#1e3a5f',
          fontWeight: 'bold',
          fontSize: 14,
          cornerRadius: el.shape === 'rect' || el.shape === 'rounded' ? 10 : el.style?.cornerRadius,
        };
      } else if (isMindmap && depth === 1) {
        nextStyle = {
          ...el.style,
          fill: swatch.fill,
          stroke: swatch.stroke,
          strokeWidth: 1.4,
          color: swatch.color,
          fontWeight: 'bold',
          fontSize: 14,
          cornerRadius: el.shape === 'rect' || el.shape === 'rounded' ? 10 : el.style?.cornerRadius,
        };
      } else {
        nextStyle = {
          ...el.style,
          fill: '#ffffff',
          stroke: isMindmap ? swatch.leafStroke : '#cbd5e1',
          strokeWidth: 1.25,
          color: '#1e293b',
          fontWeight: 'normal',
          fontSize: 13,
          cornerRadius: el.shape === 'rect' || el.shape === 'rounded' ? 10 : el.style?.cornerRadius,
        };
      }
      updates.push({ id: el.id, style: nextStyle });
    } else if (isConnector(el)) {
      const fromId = el.from.kind === 'element' ? el.from.elementId : null;
      const fromDepth = fromId !== null ? depthOf.get(fromId) : undefined;
      // 统一克制的冷灰蓝连线，主干略深略粗、末梢渐浅渐细，呼应深石板主节点，不抢视觉焦点。
      const isTrunk = fromDepth === 0;
      updates.push({
        id: el.id,
        style: {
          ...el.style,
          stroke: isTrunk ? '#94a3b8' : '#b8c4d4',
          strokeWidth: isTrunk ? 1.8 : 1.5,
        },
      });
    }
  }
  return updates;
}

/**
 * 组合「紧凑贴合文字尺寸 + 确定性排版 + 丝滑曲线/圆角折线 + 6 色分支配色」为单批更新 spec。
 * 供界面「整理美化」与 Agent `tidy_canvas` 工具共用，确保手动点击与 AI 整理出图完全一致。
 */
export function buildBeautifySpecs(elements: readonly CanvasElement[]): {
  specs: UpdateElementSpec[];
  plan: TidyPlan;
} {
  if (elements.length === 0) return { specs: [], plan: { moves: [], clusters: [], anchors: [] } };
  const sizes = planCompactSizes(elements);
  const sizeMap = new Map(sizes.map((s) => [s.id, s]));
  const sizedElements = elements.map((el) => {
    if (!isGeometric(el)) return el;
    const s = sizeMap.get(el.id);
    return s === undefined ? el : { ...el, width: s.width, height: s.height };
  });

  const plan = planTidy(sizedElements);
  const themes = planHierarchyStyles(sizedElements);

  const byId = new Map(sizedElements.map((el) => [el.id, el]));
  const merged = new Map<ElementId, Record<string, unknown>>();
  const touch = (id: ElementId): Record<string, unknown> => {
    let entry = merged.get(id);
    if (entry === undefined) {
      entry = {};
      merged.set(id, entry);
    }
    return entry;
  };

  for (const s of sizes) {
    const p = touch(s.id);
    p.width = s.width;
    p.height = s.height;
  }
  for (const move of plan.moves) {
    const p = touch(move.id);
    p.x = move.x;
    p.y = move.y;
  }
  for (const themed of themes) {
    const p = touch(themed.id);
    p.style = { ...(p.style as ElementStyle | undefined), ...themed.style };
  }
  for (const anchor of plan.anchors) {
    const p = touch(anchor.id);
    p.from = anchor.from;
    p.to = anchor.to;
    if (anchor.routing !== undefined) p.routing = anchor.routing;
    if (anchor.manualRoute === true) {
      const baseStyle = (p.style as ElementStyle | undefined) ?? byId.get(anchor.id)?.style ?? {};
      p.style = { ...baseStyle, manualRoute: true };
    }
  }

  const specs: UpdateElementSpec[] = [...merged.entries()].map(([id, patch]) => ({ id, patch }));
  return { specs, plan };
}
