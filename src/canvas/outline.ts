/* ============================================================================
 * 形状的**实际轮廓** —— 锚点该落在形状上，还是落在包围盒上
 * ============================================================================
 * 线的端点原本都按包围盒算：上边的中点、上边偏左 30% 之类的。
 * 这对矩形是对的，对椭圆和菱形就是错的 —— 一个横着的椭圆，包围盒上边
 * 偏左一点的那个点在**形状外面**，于是线进来以后箭头悬在空白处，看着像
 * 「箭头飞出去了」（用户报的就是这个）。
 *
 * 做法：从盒心朝那个点打一条射线，找到射线和真实轮廓的交点。
 * - 椭圆：(dx/a)² + (dy/b)² = 1
 * - 菱形：|dx|/a + |dy|/b = 1
 * - 三角形 / 六边形：多边形求交
 * - 矩形 / 圆角矩形 / 圆柱：包围盒就是够用的近似（圆角那点误差看不出来）
 * ========================================================================== */
import { getElementBounds, type Bounds, type CanvasElement } from '../types/canvas';
import { ARROW_GAP, aimAtCenter } from './connector-path';
import type { Point } from './viewport';

/** 归一化空间里的多边形顶点（x 按半宽、y 按半高，盒心是原点）。 */
const POLYGONS: Record<string, ReadonlyArray<readonly [number, number]>> = {
  // 上尖下宽
  triangle: [
    [0, -1],
    [1, 1],
    [-1, 1],
  ],
  hexagon: [
    [0, -1],
    [0.87, -0.5],
    [0.87, 0.5],
    [0, 1],
    [-0.87, 0.5],
    [-0.87, -0.5],
  ],
};

/** 这个元素的轮廓要不要跟包围盒分开算。 */
export function outlineKindOf(el: CanvasElement): 'ellipse' | 'diamond' | 'polygon' | 'box' {
  if (el.type !== 'shape') return 'box';
  if (el.shape === 'ellipse') return 'ellipse';
  if (el.shape === 'diamond') return 'diamond';
  if (POLYGONS[el.shape] !== undefined) return 'polygon';
  return 'box';
}

/**
 * 把包围盒上的点收回到形状轮廓上（点已经在轮廓内或轮廓就是盒子时原样返回）。
 *
 * 只沿「盒心 → 点」这条射线收缩，不换方向：线该从哪边进出、朝哪个方向，
 * 是选边那一步定的，这里只回答「落在这条边的哪个位置」。
 */
export function projectOntoOutline(bounds: Bounds, el: CanvasElement, point: Point): Point {
  const a = bounds.width / 2;
  const b = bounds.height / 2;
  if (a <= 0 || b <= 0) return point;
  const cx = bounds.x + a;
  const cy = bounds.y + b;
  const dx = point.x - cx;
  const dy = point.y - cy;
  if (dx === 0 && dy === 0) return point;

  const kind = outlineKindOf(el);
  if (kind === 'box') return point;

  // 归一化方向：包围盒上那个点对应 (dx/a, dy/b)
  const ux = dx / a;
  const uy = dy / b;

  let t: number;
  if (kind === 'ellipse') {
    t = 1 / Math.hypot(ux, uy);
  } else if (kind === 'diamond') {
    t = 1 / (Math.abs(ux) + Math.abs(uy));
  } else {
    t = polygonHit(el, ux, uy);
  }
  if (!Number.isFinite(t) || t <= 0 || t >= 1) return point;
  return { x: cx + dx * t, y: cy + dy * t };
}

/** 射线 (0,0)+λ(u) 和多边形各边的交点里，最小的那个正 λ。 */
function polygonHit(el: CanvasElement, ux: number, uy: number): number {
  const shape = el.type === 'shape' ? el.shape : 'rect';
  const poly = POLYGONS[shape];
  if (poly === undefined) return 1;
  let best = 1;
  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    // 解 λ·u = P1 + s·(P2-P1)，两段都是线段
    const ex = x2 - x1;
    const ey = y2 - y1;
    const den = ux * ey - uy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const s = (uy * x1 - ux * y1) / den;
    if (s < 0 || s > 1) continue;
    const lambda = (x1 * ey - y1 * ex) / den;
    if (lambda > 0 && lambda < best) best = lambda;
  }
  return best;
}
/**
 * 从 `from` 朝盒心看过去，落在**形状轮廓**上、再沿视线退开 `gap` 的那个点。
 *
 * 直线连线用它：先按包围盒求出交点（`aimAtCenter`），再把那个点收回轮廓上，
 * 最后沿「盒心 → 轮廓点」的方向往外让出一点空隙 —— 箭头才不会插进形状里，
 * 也不会悬在椭圆外面的空白处（那是包围盒和轮廓不一致造成的）。
 */
export function aimAtOutline(from: Point, el: CanvasElement, gap = ARROW_GAP): Point | null {
  const bounds = getElementBounds(el);
  const hit = aimAtCenter(from, bounds, 0);
  if (hit === null) return null;
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const on = projectOntoOutline(bounds, el, hit);
  const vx = on.x - cx;
  const vy = on.y - cy;
  const len = Math.hypot(vx, vy);
  if (!Number.isFinite(len) || len === 0) return on;
  const k = (len + gap) / len;
  return { x: cx + vx * k, y: cy + vy * k };
}
