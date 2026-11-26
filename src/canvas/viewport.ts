/* ============================================================================
 * 视口变换 —— 世界坐标 ↔ 屏幕坐标
 * ============================================================================
 * 契约（docs/CONTRACT.md §2-①）：元素坐标全是世界坐标，换算只发生在渲染层。
 * 这个文件就是那个「渲染层」的数学部分，所以它必须是纯函数、必须被测到。
 *
 * 约定（冻结）：
 *   screenX = (worldX - viewport.x) * zoom
 *   worldX  = screenX / zoom + viewport.x
 * 也就是 viewport.x / y 是「画布视口左上角对应的世界坐标」，
 * zoom 是「一个世界单位画多少像素」。
 *
 * 为什么单独一个文件、不塞进 store：store 是纯数据层，不认识像素。
 * 一旦有人在 store 里乘 zoom，世界坐标就不再是唯一事实了。
 * ========================================================================== */
import type { Bounds, Viewport } from '../types/canvas';

/** 缩放下限：再小元素就只剩几个像素，点不中也看不见。 */
export const MIN_ZOOM = 0.1;
/** 缩放上限：8 倍足够看清一个便签的正文。 */
export const MAX_ZOOM = 8;

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** 世界坐标 → 屏幕坐标（CSS 像素，相对画布容器左上角）。 */
export function worldToScreen(point: Point, viewport: Viewport): Point {
  return {
    x: (point.x - viewport.x) * viewport.zoom,
    y: (point.y - viewport.y) * viewport.zoom,
  };
}

/** 屏幕坐标 → 世界坐标。鼠标事件全都要先过这一层。 */
export function screenToWorld(point: Point, viewport: Viewport): Point {
  return {
    x: point.x / viewport.zoom + viewport.x,
    y: point.y / viewport.zoom + viewport.y,
  };
}

/** 元素的包围盒 → 屏幕上的矩形。宽高同样要乘 zoom。 */
export function boundsToScreen(bounds: Bounds, viewport: Viewport): Bounds {
  const origin = worldToScreen({ x: bounds.x, y: bounds.y }, viewport);
  return {
    x: origin.x,
    y: origin.y,
    width: bounds.width * viewport.zoom,
    height: bounds.height * viewport.zoom,
  };
}

/**
 * 把 zoom 夹进 [MIN_ZOOM, MAX_ZOOM]。
 * NaN 当作下限处理：NaN 一旦进了 viewport，整块画布会算成 NaN 宽度而彻底消失，
 * 而且是静默的、刷新才恢复。宁可停在最小缩放。
 */
export function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * 以屏幕上的某个点为中心缩放（滚轮缩放）。
 *
 * 核心性质：**光标下的那个世界点，缩放前后必须停在原地**。
 * 直接改 zoom 不动 x/y 的话，画面会朝左上角飘 —— 这是画布类产品最常见的 bug。
 */
export function zoomAt(viewport: Viewport, screenPoint: Point, nextZoom: number): Viewport {
  const zoom = clampZoom(nextZoom);
  const world = screenToWorld(screenPoint, viewport);
  return {
    x: world.x - screenPoint.x / zoom,
    y: world.y - screenPoint.y / zoom,
    zoom,
  };
}

/**
 * 当前可见的那块世界矩形。
 *
 * 数据层拿不到画布容器的像素尺寸（Viewport 里没有宽高），所以调用方必须把
 * 容器尺寸传进来。ContextBuilder 的 'viewport' 裁剪档用的就是这个函数的近似版。
 */
export function visibleWorldRect(viewport: Viewport, canvasSize: Size): Bounds {
  return {
    x: viewport.x,
    y: viewport.y,
    width: canvasSize.width / viewport.zoom,
    height: canvasSize.height / viewport.zoom,
  };
}

/** `fitBounds` 的边距上限：再大就没地方显示了。 */
const FIT_PADDING = 48;

/**
 * 把一块世界矩形装进屏幕：算出应该用哪个 viewport。
 *
 * 为什么需要它：模型不知道屏幕多大，Arithmetic 也常算错 —— 它把新画的图
 * 摆在现有内容下方，结果整块落到可视区外面。**用户看不见的等于没做**，
 * 所以 Agent 每次改完画布，界面拿这里的计算结果把视野拉过去。
 *
 * 三条取舍：
 * - `maxZoom` 默认 1：只缩小不放大。内容很少时放大到 4 倍看着很怪，
 *   而且用户刚看过的东西会突然变形。
 * - 边距是**屏幕像素**（48），不是世界像素 —— 缩放 4 倍时世界边距跟着变成 12，
 *   视觉上都一样宽。
 * - 内容为零尺寸（一个点）时按 1 倍显示，不然会除以 0 得到 Infinity。
 */
export function fitBounds(
  bounds: Bounds,
  canvasSize: Size,
  options: { padding?: number; maxZoom?: number } = {},
): Viewport {
  const padding = options.padding ?? FIT_PADDING;
  const maxZoom = clampZoom(options.maxZoom ?? 1);
  const usableW = Math.max(1, canvasSize.width - padding * 2);
  const usableH = Math.max(1, canvasSize.height - padding * 2);
  if (!(bounds.width > 0) || !(bounds.height > 0)) {
    return { x: bounds.x, y: bounds.y, zoom: maxZoom };
  }
  const zoom = clampZoom(Math.min(usableW / bounds.width, usableH / bounds.height, maxZoom));
  return {
    x: bounds.x - (canvasSize.width / zoom - bounds.width) / 2,
    y: bounds.y - (canvasSize.height / zoom - bounds.height) / 2,
    zoom,
  };
}
