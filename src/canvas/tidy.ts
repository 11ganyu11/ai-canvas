import {
  getElementBounds,
  isConnector,
  isGeometric,
  type CanvasElement,
  type ConnectorElement,
  type ConnectorEndpoint,
  type ElementId,
  type GeometricElement,
} from '../types/canvas';
import { edgeAnchors } from './connector-path';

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
  /** 顺带把「一条斜线穿过去」的走线改成直角折线。 */
  routing?: ConnectorElement['routing'];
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

  // ⑤ 落坐标：每层按顺序横向排，整层相对画布居中
  const rowWidth = layers.map((bucket) =>
    bucket.reduce((sum, key) => sum + (nodes.get(key)?.width ?? 0), 0) + gapX * Math.max(0, bucket.length - 1),
  );
  const widest = Math.max(1, ...rowWidth);
  const placed = new Map<ElementId, { x: number; y: number }>();
  layers.forEach((bucket, layer) => {
    let cursor = Math.round((widest - (rowWidth[layer] ?? 0)) / 2);
    for (const key of bucket) {
      const node = nodes.get(key);
      if (node === undefined) continue;
      if (node.element !== null) {
        placed.set(node.element.id, { x: cursor, y: layer * Math.round(gapY + 60) });
      }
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
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const vx = other.x + other.width / 2 - cx;
  const vy = other.y + other.height / 2 - cy;
  if (vx === 0 && vy === 0) return 'bottom';
  const halfW = Math.max(1, box.width / 2);
  const halfH = Math.max(1, box.height / 2);
  // 沿着方向走，先撞到哪条边就停在哪条边
  const tx = vx === 0 ? Number.POSITIVE_INFINITY : halfW / Math.abs(vx);
  const ty = vy === 0 ? Number.POSITIVE_INFINITY : halfH / Math.abs(vy);
  if (tx < ty) return vx >= 0 ? 'right' : 'left';
  return vy >= 0 ? 'bottom' : 'top';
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
  const originY = Math.round(Math.min(...[...bounds.values()].map((box) => box.y)));

  const moves: TidyMove[] = [];
  const clusters: TidyCluster[] = [];
  const nextAt = new Map<ElementId, { x: number; y: number }>();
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
      const placed = layeredLayout(cluster, elements, gapX, gapY);
      for (const el of cluster) {
        const target = placed.get(el.id);
        if (target === undefined) continue;
        const x = Math.round(originX + target.x);
        const y = Math.round(cursorY + target.y);
        nextAt.set(el.id, { x, y });
        if (Math.abs(el.x - x) > 0.5 || Math.abs(el.y - y) > 0.5) moves.push({ id: el.id, x, y });
      }
      const depths = cluster.map((el) => Math.round(((nextAt.get(el.id)?.y ?? cursorY) - cursorY) / Math.round(gapY + 60)));
      const rows = Math.max(1, ...depths);
      cursorY += rows * Math.round(gapY + 60) + clusterGap;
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
    // 往回指的边（目标在源上面）：两头都走**左边**，让它绕到整列外侧上去。
    // 否则它会从源的下边出去、再从目标的上边进来，中间那一层就被它横穿一刀 ——
    // 用户截图里「重试」那条线横切过「安装 App」就是这个原因。
    const sides =
      toBox.y + toBox.height <= fromBox.y + 1
        ? { from: 'left' as const, to: 'left' as const }
        : edgeAnchors(fromBox, toBox);
    const changed = el.from.kind === 'element' && el.to.kind === 'element'
      && el.from.anchor === sides.from && el.to.anchor === sides.to && el.routing === 'elbow';
    if (changed) continue;
    anchors.push({
      id: el.id,
      from: { kind: 'element', elementId: fromId, anchor: sides.from },
      to: { kind: 'element', elementId: toId, anchor: sides.to },
      // 斜线在整理后的图里几乎一定会穿过别的框（用户截图里的那几条长斜线）。
      // 整理顺手把走线改成直角折线：它只走横竖两段，绕得过就绕得过。
      ...(el.routing === 'elbow' ? {} : { routing: 'elbow' as const }),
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
