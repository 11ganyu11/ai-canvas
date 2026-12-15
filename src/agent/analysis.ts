/**
 * 画布体检 —— P1「主动发现孤立节点、重复内容、层级混乱并建议」的引擎。
 *
 * 这里全是**纯函数**：输入一组元素，输出一组结论。没有 store、没有 React、没有 LLM。
 * 这么切有两个好处：
 *   1. 每一条判断都能用「输入 JSON → 断言 JSON」测，不需要搭画布；
 *   2. 结论能直接喂给模型（`renderReport`），也能直接渲染在界面上，两边不会漂移。
 *
 * **不主动改画布**。发现问题是这一层的事，怎么改是 `arrange_elements` / `update_elements`
 * 的事，改不改由用户和模型决定。一个会自己动手的体检器，是没人敢用的。
 */

import {
  computeDegrees,
  endpointPoint,
  getElementBounds,
  isConnector,
  isGeometric,
  type Bounds,
  type CanvasElement,
  type ConnectorElement,
  type ElementId,
  type GeometricElement,
} from '../types/canvas';
import { assignEndpoints } from '../canvas/anchor-spread';
import { connectorPath, pathSegments, type ConnectorRouting, type PathSegment } from '../canvas/connector-path';

/* ---------------------------------------------------------------- 阈值 ---- */

/** 差这么点像素才算「本该对齐却没对齐」。超过就是明显不同的两列，不算问题。 */
export const ALIGN_TOLERANCE = 8;

/** 交集占「较小的那个元素」的比例超过 20% 就算重叠。 */
export const OVERLAP_RATIO = 0.2;

/** 同一类结论最多给几条。体检报告是给人和模型看的，刷屏等于没说。 */
export const MAX_FINDINGS_PER_KIND = 3;

/** 判定「完全重叠」的比例。 */
const FULL_OVERLAP = 0.99;

/* ---------------------------------------------------------------- 类型 ---- */

export type FindingKind = 'isolated' | 'duplicate' | 'overlap' | 'crossing' | 'nearly_aligned' | 'hierarchy';

/**
 * `warn` = 基本可以确定是画错了；`info` = 提一句，可能是有意为之。
 * 分两档是为了让模型知道哪些可以直接建议改、哪些要先问一句。
 */
export type FindingSeverity = 'info' | 'warn';

export interface Finding {
  kind: FindingKind;
  severity: FindingSeverity;
  elementIds: ElementId[];
  /** 一句话说清是什么，直接给人看。 */
  title: string;
  /** 为什么算问题，带上具体数字和 id。 */
  detail: string;
  /** 建议怎么办，尽量点出能用的工具。 */
  suggestion: string;
}

export interface CanvasStats {
  elementCount: number;
  geometricCount: number;
  connectorCount: number;
  /** 孤立图形数（只算 shape —— 标题本来就不连线，便签常常本来就当说明贴着）。 */
  isolatedCount: number;
}

export interface AnalysisReport {
  findings: Finding[];
  stats: CanvasStats;
}

/* ---------------------------------------------------------------- 工具 ---- */

/** 归一化文字：去掉首尾空白、把连续空白压成一个、转小写。空内容返回空串。 */
function normalizeText(raw: string): string {
  return raw.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** 元素的「文字」——连线看 label，其余看 text。 */
function textOf(el: CanvasElement): string {
  return isConnector(el) ? el.label : el.text;
}

function boundsOf(el: GeometricElement): Bounds {
  return { x: el.x, y: el.y, width: el.width, height: el.height };
}

function describeList(ids: readonly ElementId[], limit = 8): string {
  const head = ids.slice(0, limit).join('、');
  return ids.length > limit ? `${head} 等 ${ids.length} 个` : head;
}

function typeName(el: CanvasElement): string {
  if (el.type === 'connector') return '连线';
  if (el.type === 'note') return '便签';
  if (el.type === 'text') return '文本';
  return '图形';
}

/** 交集占较小者的比例。不相交返回 0。 */
function overlapRatio(a: Bounds, b: Bounds): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  if (smaller <= 0) return 0;
  return (width * height) / smaller;
}

/* ======================================================== 一、孤立节点 ==== */

function findIsolated(elements: readonly CanvasElement[]): Finding[] {
  const degrees = computeDegrees(elements);
  const loose = elements.filter((el) => isGeometric(el) && (degrees.get(el.id) ?? 0) === 0);
  if (loose.length === 0) return [];

  const findings: Finding[] = [];
  // 只报图形 —— 标题那种纯文本元素 0 度是正常的，便签常常本来就贴在旁边当说明，
  // 报出来只是噪音（实测：一张带 2 个便签的图，一打开就挂着「1 个便签没有连任何线」）。
  const shapes = loose.filter((el) => el.type === 'shape');
  if (shapes.length > 0) {
    const ids = shapes.map((el) => el.id);
    findings.push({
      kind: 'isolated',
      severity: 'info',
      elementIds: ids,
      title: `${ids.length} 个图形没有连任何线`,
      detail:
        `涉及的 id：${describeList(ids)}。它们悬在画布上，既不是任何一条线的起点也不是终点。` +
        '如果流程本来就走不到这里，那没问题；如果是漏了连线，读图的人会以为这段还没画完。',
      suggestion: '确认它们该接进流程的话，用 connect_elements 把前后串起来。',
    });
  }
  return findings;
}

/* ======================================================== 二、重复内容 ==== */

/** 新建元素尚未填写的默认占位文字 —— 刚拖出两个新框还没改名不算「内容重复」。 */
const PLACEHOLDER_TEXTS = new Set(['形状', '双击编辑文字', '双击编辑便签']);

function findDuplicates(elements: readonly CanvasElement[]): Finding[] {
  const buckets = new Map<string, CanvasElement[]>();
  for (const el of elements) {
    // 连线的标签是分支词（「是」「否」「失败」），同一张图里天然重复，
    // 而且重复是正常的 —— 把它们算进「内容重复」会一直误报（实测两条「是」就被报了一条 warn）。
    if (el.type === 'connector') continue;
    const key = normalizeText(textOf(el));
    if (key === '' || PLACEHOLDER_TEXTS.has(key)) continue; // 空白或默认占位字不算重复内容
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [el]);
    else bucket.push(el);
  }

  const findings: Finding[] = [];
  for (const group of buckets.values()) {
    if (group.length < 2) continue;
    const ids = group.map((el) => el.id);
    const shown = textOf(group[0]!).trim();
    const kinds = [...new Set(group.map(typeName))].join('、');
    findings.push({
      kind: 'duplicate',
      severity: 'warn',
      elementIds: ids,
      title: `${ids.length} 处写着一样的内容：「${shown}」`,
      detail:
        `涉及的 id：${describeList(ids)}（${kinds}）。这 ${ids.length} 处的文字都是「${shown}」，` +
        '重复通常是复制粘贴之后忘了改 —— 读图的人分不清这两处是不是同一件事。',
      suggestion: '如果它们其实是同一件事，删掉多余的；如果不是，把文字改出区别来。',
    });
  }
  return findings;
}

/* ============================================================ 三、重叠 ==== */

/** 给人看的简短元素称呼：优先显示文字摘要（最多 10 字），没写字再退回 id。 */
function shortLabel(el: GeometricElement): string {
  const clean = el.text.trim().replace(/\s+/gu, ' ');
  if (clean === '') return el.id;
  return clean.length > 10 ? `「${clean.slice(0, 10)}…」` : `「${clean}」`;
}

/**
 * 判定 `outer` 是不是垫在下面的「分组大面板」（合理包含 `inner`，不算重叠遮挡）：
 * - 大框必须是图形（shape），且面积至少是小元素的 2.2 倍、宽高均严格更大；
 * - 小元素几乎完整落在其内部（交集占比 ≥ 95%）；
 * - 大框层级垫在底下（`outer.z <= inner.z`），不会盖住小元素导致点不到。
 */
function isPanelContainer(outer: GeometricElement, inner: GeometricElement): boolean {
  if (outer.type !== 'shape') return false;
  if (outer.z > inner.z) return false;
  if (outer.width <= inner.width || outer.height <= inner.height) return false;
  const outerArea = outer.width * outer.height;
  const innerArea = inner.width * inner.height;
  if (innerArea <= 0 || outerArea < innerArea * 2.2) return false;
  return overlapRatio(boundsOf(outer), boundsOf(inner)) >= 0.95;
}

function findOverlaps(elements: readonly CanvasElement[]): Finding[] {
  const items = elements.filter(isGeometric);
  const findings: Finding[] = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      const ratio = overlapRatio(boundsOf(a), boundsOf(b));
      if (ratio <= OVERLAP_RATIO) continue;
      // 大面板垫底包住小卡片/小便签是正常的分组排版，不算重叠错误。
      if (isPanelContainer(a, b) || isPanelContainer(b, a)) continue;
      const full = ratio >= FULL_OVERLAP;
      // 同类型互压（图形压图形、便签压便签、文本压文本）或完全盖死底下元素（full）必报 warn；
      // 便签只是部分贴在图形边角当批注则温和报 info。
      const sameKindClash = a.type === b.type;
      const nameA = shortLabel(a);
      const nameB = shortLabel(b);
      findings.push({
        kind: 'overlap',
        severity: sameKindClash || full ? 'warn' : 'info',
        elementIds: [a.id, b.id],
        title: full
          ? `${nameA} 和 ${nameB} 完全重叠`
          : `${nameA} 和 ${nameB} 压在一起了（重叠约 ${Math.round(ratio * 100)}%）`,
        detail: full
          ? `${a.id} 和 ${b.id} 的边界一模一样，完全重叠 —— 底下那个一点都看不见，` +
            '选中都选不到，只能靠键盘或者日志才能发现它还在。'
          : `${a.id} 和 ${b.id} 的交集占了较小的那个的 ${Math.round(ratio * 100)}%，` +
            '文字和边框会互相穿插，看着像排版坏了。',
        suggestion:
          '用 update_elements 挪开其中一个，或者让 arrange_elements 重新排一遍；' +
          '如果确实是想叠着放，那把上面的那个改小一点、别盖住文字。',
      });
    }
  }
  return findings;
}

/* ============================================================ 四、连线交叉 ==== */

const CROSS_EPS = 1e-6;

function cross2d(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** 判断两条线段是否严格交叉，或共线重叠超过 8px（例如两条对称 elbow 折线撞在同一条横/竖轨道上）。 */
function segmentsStrictlyCross(s1: PathSegment, s2: PathSegment): boolean {
  const a = s1.from;
  const b = s1.to;
  const c = s2.from;
  const d = s2.to;

  // 快速包围盒排斥（留 2px 容差给共线重合判定）
  const COLINEAR_TOL = 2;
  if (
    Math.max(a.x, b.x) < Math.min(c.x, d.x) - COLINEAR_TOL ||
    Math.max(c.x, d.x) < Math.min(a.x, b.x) - COLINEAR_TOL ||
    Math.max(a.y, b.y) < Math.min(c.y, d.y) - COLINEAR_TOL ||
    Math.max(c.y, d.y) < Math.min(a.y, b.y) - COLINEAR_TOL
  ) {
    return false;
  }

  // 共线重叠判定：两段几乎平行且距离 ≤ 2px，且投影重叠长度 > 8px（典型对称折线撞车）
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const cdx = d.x - c.x;
  const cdy = d.y - c.y;
  const len1 = Math.hypot(abx, aby);
  const len2 = Math.hypot(cdx, cdy);
  if (len1 > 1 && len2 > 1) {
    const parallelSin = Math.abs(cross2d(abx, aby, cdx, cdy)) / (len1 * len2);
    if (parallelSin < 0.02) {
      const dist = Math.abs(cross2d(abx, aby, c.x - a.x, c.y - a.y)) / len1;
      if (dist <= COLINEAR_TOL) {
        const ux = abx / len1;
        const uy = aby / len1;
        const p1 = (c.x - a.x) * ux + (c.y - a.y) * uy;
        const p2 = (d.x - a.x) * ux + (d.y - a.y) * uy;
        const overlap = Math.min(len1, Math.max(p1, p2)) - Math.max(0, Math.min(p1, p2));
        if (overlap > 8) return true;
      }
      return false;
    }
  }

  const c1 = cross2d(abx, aby, c.x - a.x, c.y - a.y);
  const c2 = cross2d(abx, aby, d.x - a.x, d.y - a.y);
  if ((c1 >= -CROSS_EPS && c2 >= -CROSS_EPS) || (c1 <= CROSS_EPS && c2 <= CROSS_EPS)) return false;

  const c3 = cross2d(cdx, cdy, a.x - c.x, a.y - c.y);
  const c4 = cross2d(cdx, cdy, b.x - c.x, b.y - c.y);
  if ((c3 >= -CROSS_EPS && c4 >= -CROSS_EPS) || (c3 <= CROSS_EPS && c4 <= CROSS_EPS)) return false;

  return true;
}

function connectorShortName(el: ConnectorElement, byId: ReadonlyMap<ElementId, CanvasElement>): string {
  const fromEl = el.from.kind === 'element' ? byId.get(el.from.elementId) : undefined;
  const toEl = el.to.kind === 'element' ? byId.get(el.to.elementId) : undefined;
  if (fromEl !== undefined && isGeometric(fromEl) && toEl !== undefined && isGeometric(toEl)) {
    const fText = fromEl.text.trim().replace(/\s+/gu, ' ');
    const tText = toEl.text.trim().replace(/\s+/gu, ' ');
    if (fText !== '' && tText !== '') {
      const f = fText.length > 6 ? `${fText.slice(0, 6)}…` : fText;
      const t = tText.length > 6 ? `${tText.slice(0, 6)}…` : tText;
      return `「${f}→${t}」`;
    }
  }
  const label = el.label.trim();
  return label !== '' ? `「${label}」` : el.id;
}

function shareEndpoint(a: ConnectorElement, b: ConnectorElement): boolean {
  const idsA = [
    a.from.kind === 'element' ? a.from.elementId : null,
    a.to.kind === 'element' ? a.to.elementId : null,
  ].filter((id): id is ElementId => id !== null);
  const idsB = [
    b.from.kind === 'element' ? b.from.elementId : null,
    b.to.kind === 'element' ? b.to.elementId : null,
  ].filter((id): id is ElementId => id !== null);
  return idsA.some((id) => idsB.includes(id));
}

function findCrossings(elements: readonly CanvasElement[]): Finding[] {
  const connectors = elements.filter(isConnector);
  if (connectors.length < 2) return [];

  const byId = new Map<ElementId, CanvasElement>(elements.map((el) => [el.id, el]));
  const lookup = (id: ElementId): CanvasElement | undefined => byId.get(id);
  const shapes = elements.filter(isGeometric);
  const assigned = assignEndpoints(connectors, lookup);

  // 与渲染层 CanvasView 保持一致：为同侧外绕连线分配互不重合的 bypassX 轨道，避免假交叉。
  const bypassById = new Map<ElementId, number>();
  for (const side of ['right', 'left'] as const) {
    const items: Array<{ id: ElementId; minY: number; maxY: number; edgeX: number }> = [];
    for (const c of connectors) {
      const s = assigned.get(c.id);
      if (s === undefined || s.fromSide !== side || s.toSide !== side) continue;
      const minY = Math.min(s.start.y, s.end.y);
      const maxY = Math.max(s.start.y, s.end.y);
      let edgeX = side === 'right' ? Math.max(s.start.x, s.end.x) : Math.min(s.start.x, s.end.x);
      for (const sh of shapes) {
        const box = getElementBounds(sh);
        if (box.y + box.height > minY - 8 && box.y < maxY + 8) {
          edgeX = side === 'right' ? Math.max(edgeX, box.x + box.width) : Math.min(edgeX, box.x);
        }
      }
      items.push({ id: c.id, minY, maxY, edgeX });
    }
    items.sort((a, b) => a.maxY - a.minY - (b.maxY - b.minY));
    const placedLanes: Array<{ minY: number; maxY: number; laneX: number }> = [];
    for (const item of items) {
      const overlapping = placedLanes.filter(
        (lane) => lane.maxY > item.minY - 12 && lane.minY < item.maxY + 12,
      );
      let laneX = side === 'right' ? item.edgeX + 42 : item.edgeX - 42;
      for (const prev of overlapping) {
        laneX = side === 'right' ? Math.max(laneX, prev.laneX + 46) : Math.min(laneX, prev.laneX - 46);
      }
      placedLanes.push({ minY: item.minY, maxY: item.maxY, laneX });
      bypassById.set(item.id, laneX);
    }
  }

  const sampled = connectors.map((c) => {
    const s = assigned.get(c.id);
    const from = s?.start ?? endpointPoint(c.from, lookup);
    const to = s?.end ?? endpointPoint(c.to, lookup);
    const d = connectorPath(from, to, c.routing as ConnectorRouting, {
      ...(s === undefined ? {} : { fromSide: s.fromSide, toSide: s.toSide }),
      ...(bypassById.has(c.id) ? { bypassX: bypassById.get(c.id) } : {}),
    });
    return { connector: c, segments: pathSegments(d, 8) };
  });

  const findings: Finding[] = [];
  for (let i = 0; i < sampled.length; i += 1) {
    for (let j = i + 1; j < sampled.length; j += 1) {
      const a = sampled[i]!;
      const b = sampled[j]!;
      if (shareEndpoint(a.connector, b.connector)) continue;
      let crossed = false;
      for (const s1 of a.segments) {
        for (const s2 of b.segments) {
          if (segmentsStrictlyCross(s1, s2)) {
            crossed = true;
            break;
          }
        }
        if (crossed) break;
      }
      if (!crossed) continue;
      const nameA = connectorShortName(a.connector, byId);
      const nameB = connectorShortName(b.connector, byId);
      findings.push({
        kind: 'crossing',
        severity: 'warn',
        elementIds: [a.connector.id, b.connector.id],
        title: `${nameA} 与 ${nameB} 连线交叉`,
        detail: `连线 ${a.connector.id} 和 ${b.connector.id} 在画布中途交叉，容易让读图的人看混流向。`,
        suggestion: '点「整理美化」重新排层，或拖动节点位置/切换外绕走线消除交叉。',
      });
    }
  }
  return findings;
}

/* ======================================================== 五、差一点点 ==== */

interface LineKind {
  label: string;
  at: (b: Bounds) => number;
}

/** 六条参考线。顺序就是「先报哪条」的顺序：先左/上，再中心，最后右/下。 */
const LINE_KINDS: readonly LineKind[] = [
  { label: '左边缘', at: (b) => b.x },
  { label: '水平中心', at: (b) => b.x + b.width / 2 },
  { label: '右边缘', at: (b) => b.x + b.width },
  { label: '上边缘', at: (b) => b.y },
  { label: '垂直中心', at: (b) => b.y + b.height / 2 },
  { label: '下边缘', at: (b) => b.y + b.height },
];

function findNearMisses(elements: readonly CanvasElement[]): Finding[] {
  const items = elements.filter(isGeometric);
  if (items.length < 2) return [];

  const findings: Finding[] = [];
  const seen = new Set<string>();

  for (const kind of LINE_KINDS) {
    const sorted = items
      .map((el) => ({ el, value: kind.at(boundsOf(el)) }))
      .sort((a, b) => a.value - b.value || a.el.id.localeCompare(b.el.id));

    let start = 0;
    while (start < sorted.length - 1) {
      let end = start;
      // 一条「本该对齐的线」= 首尾相差不超过容差的一串。
      while (end + 1 < sorted.length && sorted[end + 1]!.value - sorted[start]!.value <= ALIGN_TOLERANCE) {
        end += 1;
      }
      const run = sorted.slice(start, end + 1);
      const spread = run[run.length - 1]!.value - run[0]!.value;
      if (run.length >= 2 && spread > 0) {
        const ids = run.map((r) => r.el.id);
        const key = [...ids].sort().join('|');
        // 同一组元素只报一条：左/中心/右会同时命中，报三条等于刷屏。
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({
            kind: 'nearly_aligned',
            severity: 'info',
            elementIds: ids,
            title: `${ids.length} 个元素差一点点就对齐了`,
            detail:
              `涉及的 id：${describeList(ids)}。它们的${kind.label} ` +
              `从 ${Math.round(run[0]!.value)} 到 ${Math.round(run[run.length - 1]!.value)}，` +
              `差了 ${Math.round(spread)} 像素 —— 说它歪吧不明显，说它齐吧又确实不齐，` +
              '这种「看着别扭但说不出哪不对」最容易让人反复微调。',
            suggestion: '用 arrange_elements 对齐一下，一次就能修好。',
          });
        }
      }
      start = end + 1;
    }
  }

  return findings;
}

/**
 * 层级混乱：连线从下往上指。
 *
 * 判据三条，缺一不可：
 * ①两端都连在元素上（自由端点的线没有「层级」可言）；
 * ②整体走向是竖向（`|dy| > |dx|`）—— 思维导图的分支是横向长出去的，往上往下的分支很正常；
 * ③箭头指向的那个元素**真在起点上面**（超过 24px 的容差，避免同一行的抖动被算成「朝上」）。
 * 另外只看**带箭头**的线：`arrow: 'none'` 表达的是「只是关联」，本来就没有方向。
 *
 * 为什么这是个问题：层级图（流程图、组织结构、导图分支）几乎总是从上往下或从左往右长。
 * 一条朝上的箭头会让读者顺着线往上找，可上面什么都没有 —— 那不是「信息」，是「惊讶」。
 * 常见成因有两种：节点放反了，或者这条线的两个端点接反了。
 */
const UPWARD_TOLERANCE = 24;

function findHierarchy(elements: readonly CanvasElement[]): Finding[] {
  const byId = new Map(elements.map((el) => [el.id, el] as const));
  const pairs: string[] = [];
  const ids: ElementId[] = [];
  for (const connector of elements.filter(isConnector)) {
    if (connector.style?.arrowEnd === false) continue;
    const { from, to } = connector;
    if (from.kind !== 'element' || to.kind !== 'element') continue;
    const source = byId.get(from.elementId);
    const target = byId.get(to.elementId);
    if (source === undefined || target === undefined) continue;
    if (!isGeometric(source) || !isGeometric(target)) continue;
    const dx = target.x + target.width / 2 - (source.x + source.width / 2);
    const dy = target.y + target.height / 2 - (source.y + source.height / 2);
    if (Math.abs(dy) <= Math.abs(dx)) continue;
    if (dy > -UPWARD_TOLERANCE) continue;
    pairs.push(`${source.id} → ${target.id}`);
    ids.push(source.id, target.id);
  }
  if (pairs.length === 0) return [];
  return [
    {
      kind: 'hierarchy',
      severity: 'info',
      elementIds: [...new Set(ids)],
      title: `${pairs.length} 条线从下往上指`,
      detail:
        `${describeList(pairs)}。层级图一般是从上往下长的，箭头朝上时读者会顺着线往上找，` +
        '而上面没有东西 —— 这一般是节点放反了，或者这条线的两头接反了。',
      suggestion: '把下面那个节点挪到上面节点的下方（或者把这条线倒过来接），也可以让 Agent 用 arrange_elements 重排一次。',
    },
  ];
}

/* ============================================================== 主入口 ==== */

/** 每类结论最多留几条 —— 必须先让 `warn` 排在 `info` 前面再截断，绝不能让几条 info 把真正严重的 warn 挤丢。 */
function cap(findings: Finding[]): Finding[] {
  const ordered = [...findings].sort((a, b) => {
    if (a.severity === b.severity) return 0;
    return a.severity === 'warn' ? -1 : 1;
  });
  return ordered.slice(0, MAX_FINDINGS_PER_KIND);
}

/**
 * 体检一张画布。纯函数，不改任何东西。
 *
 * 结论按 kind 分组返回（同类连在一起），组内先 `warn` 后 `info`，
 * 顺序固定 —— 同样的画布每次给的结论顺序一样，才好对比、才好写测试。
 */
export function analyzeCanvas(elements: readonly CanvasElement[]): AnalysisReport {
  const geometric = elements.filter(isGeometric);
  const connectors = elements.filter(isConnector);
  const degrees = computeDegrees(elements);
  const isolatedCount = geometric.filter(
    (el) => el.type === 'shape' && (degrees.get(el.id) ?? 0) === 0,
  ).length;

  const findings: Finding[] = [
    ...cap(findDuplicates(elements)),
    ...cap(findOverlaps(elements)),
    ...cap(findCrossings(elements)),
    ...cap(findIsolated(elements)),
    ...cap(findNearMisses(elements)),
    ...cap(findHierarchy(elements)),
  ];

  return {
    findings,
    stats: {
      elementCount: elements.length,
      geometricCount: geometric.length,
      connectorCount: connectors.length,
      isolatedCount,
    },
  };
}

/* -------------------------------------------------------------- 给模型看 ---- */

/**
 * 把报告渲染成一段纯文本，直接塞进提示词或者显示在界面上。
 *
 * 故意不用 Markdown（`#`、`**`）：这段文字有可能被原样显示给用户看，
 * 而气泡是按纯文本渲染的（模型爱写星号那个坑踩过一次了）。
 */
export function renderReport(report: AnalysisReport): string {
  const { stats, findings } = report;
  const head =
    `画布上有 ${stats.elementCount} 个元素：${stats.geometricCount} 个图形/文本/便签、` +
    `${stats.connectorCount} 条连线，其中 ${stats.isolatedCount} 个没连任何线。`;

  if (findings.length === 0) {
    return `${head}\n没发现什么要改的地方。`;
  }

  const lines = findings.map((f, i) => {
    const tag = f.severity === 'warn' ? '建议改' : '可以看看';
    return `${i + 1}. [${tag}] ${f.title}（${f.elementIds.join('、')}）—— ${f.detail}${f.suggestion}`;
  });
  return `${head}\n发现 ${findings.length} 处可以改进的地方：\n${lines.join('\n')}`;
}
