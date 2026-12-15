/* ============================================================================
 * 小地图（Minimap）纯几何计算层
 * ============================================================================
 * 只负责「世界坐标 ↔ 小地图像素坐标」的双向投影与视口导航反算，不碰 DOM。
 * ========================================================================== */
import {
  endpointPoint,
  getElementBounds,
  isConnector,
  isGeometric,
  type CanvasElement,
  type ElementId,
  type Viewport,
} from '../types/canvas';
import { visibleWorldRect, type Size } from './viewport';

export const MINIMAP_WIDTH = 148;
export const MINIMAP_HEIGHT = 96;
const MINIMAP_PADDING = 8;

export interface MinimapNode {
  id: ElementId;
  x: number;
  y: number;
  width: number;
  height: number;
  rx: number;
  fill: string;
  stroke: string;
  selected: boolean;
}

export interface MinimapEdge {
  id: ElementId;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface MinimapRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MinimapLayout {
  width: number;
  height: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  nodes: MinimapNode[];
  edges: MinimapEdge[];
  viewportRect: MinimapRect;
  elementCount: number;
}

function nodeColorsOf(el: CanvasElement): { fill: string; stroke: string } {
  const rawFill = el.style?.fill;
  if (el.type === 'note') {
    return {
      fill: rawFill !== undefined && rawFill !== 'transparent' ? rawFill : '#fef3c7',
      stroke: el.style?.stroke ?? '#e2c474',
    };
  }
  if (el.type === 'text') {
    return {
      fill: '#cbd5e1',
      stroke: 'none',
    };
  }
  const fill = rawFill !== undefined && rawFill !== 'transparent' ? rawFill : '#ffffff';
  const stroke = el.style?.stroke !== undefined && el.style.stroke !== 'transparent' ? el.style.stroke : '#94a3b8';
  return { fill, stroke };
}

/** 计算小地图中所有节点、连线以及当前视口框的投影坐标。 */
export function computeMinimap(
  elements: readonly CanvasElement[],
  viewport: Viewport,
  canvasSize: Size,
  selectedIds: ReadonlySet<ElementId> = new Set(),
  mapSize: Size = { width: MINIMAP_WIDTH, height: MINIMAP_HEIGHT },
): MinimapLayout {
  const safeCanvas: Size = {
    width: Math.max(1, canvasSize.width),
    height: Math.max(1, canvasSize.height),
  };
  const viewWorld = visibleWorldRect(viewport, safeCanvas);

  let minX = viewWorld.x;
  let minY = viewWorld.y;
  let maxX = viewWorld.x + viewWorld.width;
  let maxY = viewWorld.y + viewWorld.height;

  const byId = new Map<ElementId, CanvasElement>();
  const geoms: CanvasElement[] = [];
  for (const el of elements) {
    byId.set(el.id, el);
    if (!isGeometric(el)) continue;
    geoms.push(el);
    const b = getElementBounds(el);
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }

  const rawW = Math.max(1, maxX - minX);
  const rawH = Math.max(1, maxY - minY);
  const pad = Math.max(40, Math.max(rawW, rawH) * 0.08);
  const worldMinX = minX - pad;
  const worldMinY = minY - pad;
  const worldW = rawW + pad * 2;
  const worldH = rawH + pad * 2;

  const innerW = Math.max(1, mapSize.width - MINIMAP_PADDING * 2);
  const innerH = Math.max(1, mapSize.height - MINIMAP_PADDING * 2);
  const scale = Math.min(innerW / worldW, innerH / worldH);
  const offsetX = MINIMAP_PADDING + (innerW - worldW * scale) / 2 - worldMinX * scale;
  const offsetY = MINIMAP_PADDING + (innerH - worldH * scale) / 2 - worldMinY * scale;

  const px = (wx: number): number => wx * scale + offsetX;
  const py = (wy: number): number => wy * scale + offsetY;

  const nodes: MinimapNode[] = geoms.map((el) => {
    const b = getElementBounds(el);
    const { fill, stroke } = nodeColorsOf(el);
    return {
      id: el.id,
      x: px(b.x),
      y: py(b.y),
      width: Math.max(3, b.width * scale),
      height: Math.max(2, b.height * scale),
      rx: el.type === 'shape' && el.shape === 'ellipse' ? 99 : 1.5,
      fill,
      stroke,
      selected: selectedIds.has(el.id),
    };
  });

  const lookup = (id: ElementId): CanvasElement | undefined => byId.get(id);
  const edges: MinimapEdge[] = [];
  for (const el of elements) {
    if (!isConnector(el)) continue;
    const from = endpointPoint(el.from, lookup);
    const to = endpointPoint(el.to, lookup);
    edges.push({
      id: el.id,
      x1: px(from.x),
      y1: py(from.y),
      x2: px(to.x),
      y2: py(to.y),
    });
  }

  const rawVw = viewWorld.width * scale;
  const rawVh = viewWorld.height * scale;
  const viewportRect: MinimapRect = {
    x: px(viewWorld.x),
    y: py(viewWorld.y),
    width: Math.max(12, rawVw),
    height: Math.max(8, rawVh),
  };

  return {
    width: mapSize.width,
    height: mapSize.height,
    scale,
    offsetX,
    offsetY,
    nodes,
    edges,
    viewportRect,
    elementCount: elements.length,
  };
}

/** 点击小地图上任意一点时，反算让该世界坐标居中的新视口。 */
export function minimapPointToViewport(
  point: { x: number; y: number },
  layout: Pick<MinimapLayout, 'scale' | 'offsetX' | 'offsetY'>,
  currentZoom: number,
  canvasSize: Size,
): Viewport {
  const safeZoom = Math.max(0.05, currentZoom);
  const worldX = (point.x - layout.offsetX) / layout.scale;
  const worldY = (point.y - layout.offsetY) / layout.scale;
  return {
    x: worldX - canvasSize.width / (2 * safeZoom),
    y: worldY - canvasSize.height / (2 * safeZoom),
    zoom: safeZoom,
  };
}

/** 按住小地图视口框拖动 `(dxMap, dyMap)` 像素时，反算平移后的新视口。 */
export function minimapDragToViewport(
  startViewport: Viewport,
  dxMap: number,
  dyMap: number,
  layout: Pick<MinimapLayout, 'scale'>,
): Viewport {
  const safeScale = Math.max(1e-6, layout.scale);
  return {
    x: startViewport.x + dxMap / safeScale,
    y: startViewport.y + dyMap / safeScale,
    zoom: startViewport.zoom,
  };
}
