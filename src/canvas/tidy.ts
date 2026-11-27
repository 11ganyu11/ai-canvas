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
 * 按箭头方向分层，**回边不算数**。
 *
 * 为什么不能用「最长路径」直接算：流程图里常有回边（重试 → 回到上一步），
 * 它在图上是个环，最长路径遇到环会一路加下去，最后整条链被拆散、顺序还反了。
 * 所以先用深度优先找出一组「回边」丢掉，剩下的图是 DAG，再按最长路径分层。
 * 回边本身照样画出来（它通常还要绕着画）。
 */
function layerGraph(
  members: readonly GeometricElement[],
  connectors: readonly CanvasElement[],
): { layers: GeometricElement[][]; backEdges: Array<[ElementId, ElementId]> } {
  const ids = new Set(members.map((el) => el.id));
  const edges: Array<[ElementId, ElementId]> = [];
  for (const el of connectors) {
    if (!isConnector(el)) continue;
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from === null || to === null || !ids.has(from) || !ids.has(to) || from === to) continue;
    edges.push([from, to]);
  }

  // 深度优先标出回边（指向「还在栈里」的节点）
  const outgoing = new Map<ElementId, ElementId[]>();
  for (const [from, to] of edges) {
    const bucket = outgoing.get(from);
    if (bucket === undefined) outgoing.set(from, [to]);
    else bucket.push(to);
  }
  const state = new Map<ElementId, 'visiting' | 'done'>();
  const backEdges: Array<[ElementId, ElementId]> = [];
  const walk = (id: ElementId): void => {
    state.set(id, 'visiting');
    for (const next of outgoing.get(id) ?? []) {
      const seen = state.get(next);
      if (seen === 'visiting') backEdges.push([id, next]);
      else if (seen === undefined) walk(next);
    }
    state.set(id, 'done');
  };
  // 从「没有入边」的节点开始走，剩下的（纯环）也走一遍
  const hasIncoming = new Set(edges.map(([, to]) => to));
  for (const el of members) if (!hasIncoming.has(el.id)) walk(el.id);
  for (const el of members) if (state.get(el.id) === undefined) walk(el.id);

  const back = new Set(backEdges.map(([from, to]) => `${from}->${to}`));
  const layerOf = new Map<ElementId, number>(members.map((el) => [el.id, 0]));
  const dag = edges.filter(([from, to]) => !back.has(`${from}->${to}`));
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

  const layers: GeometricElement[][] = [];
  for (const el of members) {
    const index = layerOf.get(el.id) ?? 0;
    const bucket = layers[index];
    if (bucket === undefined) layers[index] = [el];
    else bucket.push(el);
  }
  for (const bucket of layers) bucket?.sort((a, b) => a.z - b.z);
  return { layers: layers.filter((bucket): bucket is GeometricElement[] => bucket !== undefined), backEdges };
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

  // 没连线的按「文字像 / 同类」归并
  const freeGroups: GeometricElement[][] = [];
  for (const el of loose) {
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
      // 有连线的簇：顺着箭头一层一层往下排，**同层的横向排开**。
      // 回边（重试回路）不参与分层，否则环会把整条链拆散、顺序还反了。
      const { layers } = layerGraph(cluster, elements);
      const widest = Math.max(...layers.map((layer) => layer.length));
      layers.forEach((layer, depth) => {
        const offset = Math.round(((widest - layer.length) / 2) * stepX);
        layer.forEach((el, index) => {
          const x = Math.round(originX + offset + index * stepX + (cellW - el.width) / 2);
          const y = Math.round(cursorY + depth * stepY);
          nextAt.set(el.id, { x, y });
          if (Math.abs(el.x - x) > 0.5 || Math.abs(el.y - y) > 0.5) {
            moves.push({ id: el.id, x, y });
          }
        });
      });
      cursorY += layers.length * stepY - gapY + clusterGap;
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
    const sides = edgeAnchors(boxAt(fromEl), boxAt(toEl));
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