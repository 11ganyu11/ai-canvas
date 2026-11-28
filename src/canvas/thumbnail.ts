/* ============================================================================
 * 缩略图 —— 项目列表里那个小方块
 * ============================================================================
 * 只回答一个问题：「这个项目里大概长什么样」。
 *
 * 为什么不用 <img> 截图：截图要么在保存时生成（几十 KB 的 base64 落盘，
 * 每次改动都要重算），要么用 canvas 现画（列表里十几个项目就是十几个 canvas 上下文）。
 * 这里输出的是**一堆矩形 + 几条 path**，交给 SVG 缩放，几十个元素也只有几 KB，
 * 而且跟着主题走、放大不糊。
 *
 * 为什么不算文字：缩略图里 4px 的字只会变成一团噪点。用色块表示位置和体量就够了。
 * ========================================================================== */
import { connectorPath } from './connector-path';
import {
  endpointPoint,
  getElementBounds,
  isConnector,
  type CanvasDoc,
  type CanvasElement,
  type ElementId,
} from '../types/canvas';

/** 一个色块。坐标就是世界坐标，缩放交给 viewBox —— 别在这换算像素。 */
export interface ThumbRect {
  key: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  fill: string;
}

export interface ThumbPath {
  key: string;
  d: string;
  stroke: string;
}

export interface Thumbnail {
  /** `x y width height`，已经含了留白。 */
  viewBox: string;
  rects: ThumbRect[];
  paths: ThumbPath[];
}

/** 缩略图里最多画这么多个元素。多了只会糊成一团，也不值得为列表付这份渲染钱。 */
export const THUMB_MAX_SHAPES = 60;
/** 画布内容四周留的空白（世界坐标单位）。 */
export const THUMB_PADDING = 12;

const FILL: Record<string, string> = {
  shape: '#c7d2fe',
  note: '#fde68a',
  text: '#e2e8f0',
};
const CONNECTOR_STROKE = '#94a3b8';

export function buildThumbnail(doc: CanvasDoc): Thumbnail | null {
  if (doc.elements.length === 0) return null;

  const lookup = new Map<ElementId, CanvasElement>(doc.elements.map((el) => [el.id, el]));
  const rects: ThumbRect[] = [];
  const paths: ThumbPath[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const element of doc.elements) {
    const bounds = getElementBounds(element);
    minX = Math.min(minX, bounds.x);
    minY = Math.min(minY, bounds.y);
    maxX = Math.max(maxX, bounds.x + bounds.width);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  }

  let drawn = 0;
  for (const element of doc.elements) {
    if (drawn >= THUMB_MAX_SHAPES) break;
    drawn += 1;
    if (isConnector(element)) {
      const from = endpointPoint(element.from, (id) => lookup.get(id));
      const to = endpointPoint(element.to, (id) => lookup.get(id));
      paths.push({
        key: element.id,
        d: connectorPath(from, to, element.routing),
        stroke: CONNECTOR_STROKE,
      });
      continue;
    }
    const bounds = getElementBounds(element);
    rects.push({
      key: element.id,
      x: bounds.x,
      y: bounds.y,
      width: Math.max(1, bounds.width),
      height: Math.max(1, bounds.height),
      // 世界坐标里的圆角跟着元素走没意义，缩到缩略图尺寸都是 1px。
      rx: element.type === 'shape' ? 6 : 4,
      fill: FILL[element.type] ?? FILL['shape']!,
    });
  }

  // 全是连线、或者元素尺寸都是 0 时（手改过存储），min/max 会算出 0 宽高。
  // viewBox 宽度为 0 是合法的，但浏览器会直接不画 —— 给个最小尺寸兜住。
  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const pad = Math.max(THUMB_PADDING, Math.max(width, height) * 0.04);
  const viewBox = `${minX - pad} ${minY - pad} ${width + pad * 2} ${height + pad * 2}`;
  return { viewBox, rects, paths };
}