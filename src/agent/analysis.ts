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
  isConnector,
  isGeometric,
  type Bounds,
  type CanvasElement,
  type ElementId,
  type GeometricElement,
} from '../types/canvas';

/* ---------------------------------------------------------------- 阈值 ---- */

/** 差这么点像素才算「本该对齐却没对齐」。超过就是明显不同的两列，不算问题。 */
export const ALIGN_TOLERANCE = 8;

/** 交集占「较小的那个元素」的比例超过它才算重叠。 */
export const OVERLAP_RATIO = 0.3;

/** 同一类结论最多给几条。体检报告是给人和模型看的，刷屏等于没说。 */
export const MAX_FINDINGS_PER_KIND = 3;

/** 判定「完全重叠」的比例。 */
const FULL_OVERLAP = 0.99;

/* ---------------------------------------------------------------- 类型 ---- */

export type FindingKind = 'isolated' | 'duplicate' | 'overlap' | 'nearly_aligned' | 'hierarchy';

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
  /** 孤立元素数（只算图形和便签 —— 标题文本本来就不连线）。 */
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
  // 只从图形和便签里取 —— 标题那种纯文本元素 0 度是正常的，说了只会变噪音。
  // 注意这里没有单独的 `type !== 'text'` 判断：下面这两个分组天然把它排除了，
  // 多写一道看起来像防线，其实谁也拦不住、也没人测得出来（变异测试证实过）。
  // 图形和便签还要分开说：图形孤立基本是漏了连线，便签常常本来就是贴在旁边的说明。
  for (const group of ['shape', 'note'] as const) {
    const picked = loose.filter((el) => el.type === group);
    if (picked.length === 0) continue;
    const ids = picked.map((el) => el.id);
    const noun = group === 'shape' ? '图形' : '便签';
    findings.push({
      kind: 'isolated',
      severity: 'info',
      elementIds: ids,
      title: `${ids.length} 个${noun}没有连任何线`,
      detail:
        group === 'shape'
          ? `涉及的 id：${describeList(ids)}。它们悬在画布上，既不是任何一条线的起点也不是终点。` +
            '如果流程本来就走不到这里，那没问题；如果是漏了连线，读图的人会以为这段还没画完。'
          : `涉及的 id：${describeList(ids)}。便签常常本来就是贴在旁边的说明，不一定要连线 ——` +
            '提这一句只是让你确认一下，别漏了该接上的那条。',
      suggestion:
        group === 'shape'
          ? '确认它们该接进流程的话，用 connect_elements 把前后串起来。'
          : '如果它只是说明文字，忽略这条就行。',
    });
  }
  return findings;
}

/* ======================================================== 二、重复内容 ==== */

function findDuplicates(elements: readonly CanvasElement[]): Finding[] {
  const buckets = new Map<string, CanvasElement[]>();
  for (const el of elements) {
    const key = normalizeText(textOf(el));
    if (key === '') continue; // 「都是空的」不算重复内容，那是另一回事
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

function findOverlaps(elements: readonly CanvasElement[]): Finding[] {
  const items = elements.filter(isGeometric);
  const findings: Finding[] = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      const ratio = overlapRatio(boundsOf(a), boundsOf(b));
      if (ratio <= OVERLAP_RATIO) continue;
      const full = ratio >= FULL_OVERLAP;
      // 便签压在图形上多半是有意为之（批注），两个图形压在一起基本是没摆好。
      const bothShapes = a.type === 'shape' && b.type === 'shape';
      findings.push({
        kind: 'overlap',
        severity: bothShapes ? 'warn' : 'info',
        elementIds: [a.id, b.id],
        title: full
          ? `${a.id} 和 ${b.id} 完全重叠`
          : `${a.id} 和 ${b.id} 压在一起了（重叠约 ${Math.round(ratio * 100)}%）`,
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

/* ======================================================== 四、差一点点 ==== */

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

/** 每类结论最多留几条 —— 免得出一个 200 元素的画布刷出 200 条。 */
function cap(findings: Finding[]): Finding[] {
  return findings.slice(0, MAX_FINDINGS_PER_KIND);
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
    (el) => el.type !== 'text' && (degrees.get(el.id) ?? 0) === 0,
  ).length;

  const findings: Finding[] = [
    ...cap(findDuplicates(elements)),
    ...cap(findOverlaps(elements)),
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
