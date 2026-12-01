import {
  endpointPoint,
  getElementBounds,
  isConnector,
  unionBounds,
  type Bounds,
  type CanvasDoc,
  type CanvasElement,
  type ElementId,
  type GeometricElement,
  type TextElement,
} from '../types/canvas';
import { assignEndpoints } from './anchor-spread';
import { arrowHeadAt, arrowHeadPath, connectorPath } from './connector-path';
import { aimAtOutline } from './outline';
import { charWidth } from './text-metrics';

/**
 * 把画布导出成 SVG / JSON。
 *
 * 为什么不直接截图：截图拿不到「别人手里的画布」，也没法在别的软件里改。
 * SVG 是矢量的，放进 PPT、文档、设计稿都不糊；JSON 是数据本身，
 * 换台机器导进去还是同一张图（这正是课程要求的「数据结构可序列化」）。
 */
export const EXPORT_PADDING = 40;

/** 转义成能塞进 XML 文本里的形式 —— 用户随手打一个 & 就是非法 XML。 */
export function escapeXml(raw: string): string {
  return raw
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;');
}

function shapeMarkup(el: GeometricElement): string {
  const { x, y, width: w, height: h } = el;
  // 颜色是用户能改的字符串，也是导入的 JSON 能塞进来的字符串 ——
  // 不转义的话，一个 `style.fill` 就能把 `/><script>` 带进 SVG。
  const stroke = escapeXml(el.style?.stroke ?? (el.type === 'note' ? '#eab308' : '#c9d3e2'));
  const fill = escapeXml(el.style?.fill ?? (el.type === 'note' ? '#fef9c3' : '#ffffff'));
  const rawWidth = el.style?.strokeWidth;
  const sw = typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? rawWidth : 1.5;
  const common = `fill="${fill}" stroke="${stroke}" stroke-width="${sw}"`;
  if (el.type === 'note') {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" ${common}/>`;
  }
  if (el.type === 'text') {
    return '';
  }
  switch (el.shape) {
    case 'ellipse':
      return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" ${common}/>`;
    case 'rounded':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(12, w / 4, h / 4)}" ${common}/>`;
    case 'diamond':
      return `<polygon points="${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}" ${common}/>`;
    case 'triangle':
      return `<polygon points="${x + w / 2},${y} ${x + w},${y + h} ${x},${y + h}" ${common}/>`;
    case 'hexagon':
      return `<polygon points="${x + w * 0.25},${y} ${x + w * 0.75},${y} ${x + w},${y + h / 2} ${x + w * 0.75},${y + h} ${x + w * 0.25},${y + h} ${x},${y + h / 2}" ${common}/>`;
    case 'cylinder':
      return [
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${common}/>`,
        `<ellipse cx="${x + w / 2}" cy="${y}" rx="${w / 2}" ry="${Math.min(10, h / 6)}" ${common}/>`,
      ].join('');
    case 'rect':
    default:
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" ${common}/>`;
  }
}

/**
 * 按可用宽度把文字切成行（导出要的是**每一行的内容**，
 * 而 `wrapLines()` 只回答「会占几行」—— 那是给自动长高算高度用的）。
 */
export function layoutLines(text: string, fontSize: number, available: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (paragraph.length === 0) {
      out.push('');
      continue;
    }
    let line = '';
    let used = 0;
    for (const ch of paragraph) {
      const w = charWidth(ch, fontSize);
      if (used + w > available && line !== '') {
        out.push(line);
        line = ch;
        used = w;
      } else {
        line += ch;
        used += w;
      }
    }
    if (line !== '') out.push(line);
  }
  return out.length === 0 ? [''] : out;
}

/** 元素上的字：按框宽折行，一行一个 <text>。 */
function textMarkup(el: GeometricElement): string {
  const text = (el as TextElement).text;
  if (text === undefined || text.trim() === '') return '';
  const fontSize = el.style?.fontSize ?? (el.type === 'note' ? 14 : 16);
  const color = el.style?.color ?? '#0b1220';
  const lines = layoutLines(text, fontSize, Math.max(20, el.width - 24));
  const lineHeight = fontSize * 1.4;
  const startY = el.y + (el.height - lines.length * lineHeight) / 2 + fontSize;
  const weight = el.style?.fontWeight === 'bold' ? ' font-weight="bold"' : '';
  return lines
    .map(
      (line, index) =>
        `<text x="${el.x + el.width / 2}" y="${startY + index * lineHeight}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif" font-size="${fontSize}"${weight} fill="${escapeXml(color)}" text-anchor="middle" dominant-baseline="middle">${escapeXml(line)}</text>`,
    )
    .join('');
}

/**
 * 从整张画布里挑出「要导出的那几块」。
 *
 * 三条规矩，都是为了让导出的图**自己站得住**：
 * ①只要被选中的几何元素；
 * ②连线的两端都在结果里才要 —— 只导出一个框不导出它和下一个框之间的线，读者接不上；
 * ③反过来，两端都在的连线**即使没被选中也带上**：用户选了两个框，想导出的就是
 *   「这两个框以及它们之间的关系」，少一条线就少了一半信息。
 */
export function pickExportElements(
  elements: readonly CanvasElement[],
  ids: readonly ElementId[],
): CanvasElement[] {
  const wanted = new Set(ids);
  const kept = elements.filter((el) => !isConnector(el) && wanted.has(el.id));
  const keptIds = new Set(kept.map((el) => el.id));
  const drawable = (connector: Extract<CanvasElement, { type: 'connector' }>): boolean =>
    [connector.from, connector.to].every(
      (end) => end.kind === 'point' || keptIds.has(end.elementId),
    );
  const connectors = elements.filter(
    (el): el is Extract<CanvasElement, { type: 'connector' }> => isConnector(el) && drawable(el),
  );
  // 按 z 排：导出图和画布上的叠放顺序要一致，否则压着的关系会反。
  return [...connectors, ...kept]
    .slice()
    .sort((a, b) => a.z - b.z)
    .slice();
}

/**
 * 只含选中元素的那份文档（导出选中时用）。
 *
 * 标题带上「（选中部分）」不是装饰：导出的 JSON 再导回来是一张新画布，
 * 不标出来，用户过两天看到两份同名文件分不清哪份是整张、哪份是片段。
 */
export function subsetDoc(doc: CanvasDoc, ids: readonly ElementId[]): CanvasDoc {
  const picked = pickExportElements(doc.elements, ids);
  return {
    ...doc,
    title: doc.title.trim() === '' ? '画布（选中部分）' : `${doc.title}（选中部分）`,
    elements: picked,
  };
}

export interface SvgExportOptions {
  padding?: number;
  background?: string;
}

export interface SvgExport {
  svg: string;
  width: number;
  height: number;
  /** 内容在 SVG 里的原点（世界坐标）—— 导出时整体平移过去。 */
  origin: { x: number; y: number };
}

/** 把整张画布渲染成一段独立的 SVG 文本（不含外部资源，能直接当图片用）。 */
export function toSvg(doc: CanvasDoc, options: SvgExportOptions = {}): SvgExport {
  const padding = options.padding ?? EXPORT_PADDING;
  const background = options.background ?? '#ffffff';
  const elements = doc.elements;
  const lookup = (id: ElementId): CanvasElement | undefined => elements.find((el) => el.id === id);
  const content = unionBounds(elements, lookup) ?? { x: 0, y: 0, width: 400, height: 300 };
  const origin = { x: content.x - padding, y: content.y - padding };
  const width = Math.max(1, Math.round(content.width + padding * 2));
  const height = Math.max(1, Math.round(content.height + padding * 2));

  const connectors = elements.filter((el): el is Extract<CanvasElement, { type: 'connector' }> => isConnector(el));
  const ends = assignEndpoints(connectors, lookup);
  const connectorMarkup = connectors
    .map((connector) => {
      const ends2 = ends.get(connector.id);
      // 自由端点（`kind: 'point'`）的连线没有「挂在哪条边」这回事，assignEndpoints
      // 会直接跳过它 —— 早先这里 `return ''` 就把整条线吞了。退回端点坐标重画。
      if (ends2 === undefined) {
        if (connector.from.kind !== 'point' && connector.to.kind !== 'point') return '';
        const freeFrom = endpointPoint(connector.from, lookup);
        const freeTo = endpointPoint(connector.to, lookup);
        const freePath = connectorPath(freeFrom, freeTo, connector.routing, {});
        const freeHead = arrowHeadPath(freePath, 'end');
        return `<path d="${freePath}" fill="none" stroke="${escapeXml(connector.style?.stroke ?? '#8b97a8')}" stroke-width="${connector.style?.strokeWidth ?? 1.7}"/>${freeHead === null ? '' : `<path d="${freeHead}" fill="${escapeXml(connector.style?.stroke ?? '#8b97a8')}"/>`}`;
      }
      // 直线冲着框心去、在边框上截断 —— 和画布上同一套算法，导出才不会长得不一样。
      const straight = connector.routing === 'straight';
      const elementOf = (id: ElementId): CanvasElement | null => lookup(id) ?? null;
      const fromBox = connector.from.kind === 'element' ? elementOf(connector.from.elementId) : null;
      const toBox = connector.to.kind === 'element' ? elementOf(connector.to.elementId) : null;
      const aimedFrom = straight && fromBox !== null ? aimAtOutline(ends2.end, fromBox) ?? ends2.start : ends2.start;
      const aimedTo = straight && toBox !== null ? aimAtOutline(aimedFrom, toBox) ?? ends2.end : ends2.end;
      const d = connectorPath(aimedFrom, aimedTo, connector.routing, {
        fromSide: ends2.fromSide,
        toSide: ends2.toSide,
        // 导出的图也要给箭头让出边框，否则 PNG / SVG 里箭头同样被框盖掉一半。
        arrowStart: !straight && connector.style?.arrowStart === true,
        arrowEnd: !straight && connector.style?.arrowEnd !== false,
      });
      // 箭头自己画三角形（和画布上同一个函数），别用 <marker>：marker 的视口
      // 会裁掉旋转后的一半三角形，导出的图里箭头就是残的。
      // 方向按**这一端的边**算（法线指向框内），折线的末段怎么拐都不影响；
      // 直线没有边可用，退回「按最后一段的方向」。
      const bySide = straight ? null : arrowHeadAt(ends2.end, ends2.toSide);
      const head =
        connector.style?.arrowEnd === false ? null : (bySide ?? arrowHeadPath(d, 'end'));
      // 颜色/线宽跟着元素自己的样式走 —— 画布上是蓝的、导出成灰的，用户会以为导错了。
      const color = escapeXml(connector.style?.stroke ?? '#8b97a8');
      const rawWidth = connector.style?.strokeWidth;
      const width = typeof rawWidth === 'number' && Number.isFinite(rawWidth) ? rawWidth : 1.7;
      const headPath = head === null ? '' : `<path d="${head}" fill="${color}"/>`;
      const startHead =
        !straight && connector.style?.arrowStart === true
          ? arrowHeadAt(ends2.start, ends2.fromSide)
          : null;
      const startPath = startHead === null ? '' : `<path d="${startHead}" fill="${color}"/>`;
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}"/>${startPath}${headPath}`;
    })
    .join('');

  const geometric = elements.filter((el): el is GeometricElement => !isConnector(el));
  const body = geometric
    .sort((a, b) => a.z - b.z)
    .map((el) => `<g>${shapeMarkup(el)}${textMarkup(el)}</g>`)
    .join('');

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${background}"/>`,
    `<g transform="translate(${-origin.x} ${-origin.y})">${connectorMarkup}${body}</g>`,
    '</svg>',
  ].join('');

  return { svg, width, height, origin };
}

/** 导出成 JSON 文本 —— 就是画布数据本身，换台机器导回去还是同一张图。 */
export function toJson(doc: CanvasDoc): string {
  return JSON.stringify(doc, null, 2);
}

/** 导出的文件名：带画布标题和日期，一次导好几份时能分清。 */
export function exportFileName(title: string, extension: string, now: Date = new Date()): string {
  const safe = title.trim() === '' ? 'canvas' : title.trim().replace(/[\\/:*?"<>|\s]+/gu, '-');
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  return `${safe}-${stamp}.${extension}`;
}

/** 导出用的内容范围（给测试和「导出空画布」兜底用）。 */
export function exportBounds(elements: readonly CanvasElement[]): Bounds {
  const lookup = (id: ElementId): CanvasElement | undefined => elements.find((el) => el.id === id);
  return unionBounds(elements, lookup) ?? { x: 0, y: 0, width: 0, height: 0 };
}

export { getElementBounds };