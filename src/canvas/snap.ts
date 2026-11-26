/* ============================================================================
 * 对齐吸附 —— 拖元素时「差一点点对齐」自动变成「真的对齐」
 * ============================================================================
 * analysis.ts 里的 nearly_aligned 只能**发现**差一点对齐，用户想改还是得
 * 自己一个像素一个像素地挪。吸附是「预防」那一半。
 *
 * 三条口径：
 *   1. 参考线是每个元素的六条边/中线（左中右、上中下），移动中的元素也拿
 *      自己这六条去比，取**差值最小且不超过阈值**的那一条。
 *   2. 只吸够近的，不强制对齐 —— 没有够近的参考线就原样返回 0 偏移。
 *   3. 差值正好是 0 时也返回一条参考线（偏移 0）：用户已经对齐了，
 *      但把那条线画出来能告诉他「这一段是对齐的」。
 *
 * 纯函数：不碰 store、不碰 DOM，输入输出全是世界坐标。
 * ========================================================================== */
import type { Bounds } from '../types/canvas';
import type { ResizeHandle } from './resize';

/** 世界坐标里差多少以内算「差点对齐」。6 是缩放 100% 时的六个屏幕像素。 */
export const SNAP_THRESHOLD = 6;

export type SnapAxis = 'x' | 'y';


export interface SnapGuide {
  axis: SnapAxis;
  /** 参考线所在的世界坐标（竖向线给 x，横向线给 y）。 */
  at: number;
  /** 这条线在另一个方向上要画多长：取移动元素和目标元素的并集。 */
  from: number;
  to: number;
}

export interface SnapResult {
  /** 要把移动元素推多远才对齐。没有够近的参考线时是 0。 */
  dx: number;
  dy: number;
  /** 这一帧该画哪些参考线。 */
  guides: SnapGuide[];
}

const AXES: readonly SnapAxis[] = ['x', 'y'];

/** 一个盒子在某个轴上的三条参考线：起始边、中线、结束边。 */
function linesOf(box: Bounds, axis: SnapAxis): number[] {
  if (axis === 'x') return [box.x, box.x + box.width / 2, box.x + box.width];
  return [box.y, box.y + box.height / 2, box.y + box.height];
}

/** 一个盒子在**另一个**轴上的跨度，用来决定参考线画多长。 */
function spanOf(box: Bounds, axis: SnapAxis): { from: number; to: number } {
  return axis === 'x'
    ? { from: box.y, to: box.y + box.height }
    : { from: box.x, to: box.x + box.width };
}

interface Best {
  delta: number;
  at: number;
  target: Bounds;
}

/**
 * 算出把 `moving` 推到和 `targets` 里某条参考线对齐，需要的偏移量。
 *
 * 多个候选时取**差值绝对值最小**的那个；同样大时先来的赢（目标是按 z 序传进来的，
 * 顺序稳定意味着「同样一次拖动永远吸到同一根线上」，不会在两根线之间跳）。
 */
export function snapBounds(
  moving: Bounds,
  targets: readonly Bounds[],
  threshold: number = SNAP_THRESHOLD,
): SnapResult {
  const result: SnapResult = { dx: 0, dy: 0, guides: [] };

  for (const axis of AXES) {
    let best: Best | null = null;
    for (const target of targets) {
      for (const line of linesOf(target, axis)) {
        for (const mine of linesOf(moving, axis)) {
          const delta = line - mine;
          if (Math.abs(delta) > threshold) continue;
          if (best === null || Math.abs(delta) < Math.abs(best.delta)) {
            best = { delta, at: line, target };
          }
        }
      }
    }
    if (best === null) continue;

    if (axis === 'x') result.dx = best.delta;
    else result.dy = best.delta;

    // 偏移 0 也要画线（见文件头第 3 条）；但要避免同一条线重复出现。
    const span = spanOf(best.target, axis);
    const mine = spanOf(moving, axis);
    const from = Math.min(span.from, mine.from);
    const to = Math.max(span.to, mine.to);
    if (!result.guides.some((g) => g.axis === axis && g.at === best!.at)) {
      result.guides.push({ axis, at: best.at, from, to });
    }
  }

  return result;
}
/**
 * 改大小时的吸附：把**正在动的那条边**吸到别人的对齐线上。
 *
 * 为什么不能用 `snapBounds()`：它只会整体平移（`dx/dy` 一样），
 * 而拖右下角的时候左边和上边是不动的 —— 整体平移会把不该动的那条边也拖走。
 * 所以这里按把手拆成「哪几条边在动」，一条一条吸。
 */
export interface ResizeSnap {
  box: Bounds;
  guides: SnapGuide[];
}

const EPSILON = 0.0001;

function edgeSides(handle: ResizeHandle): { x: 'start' | 'end' | null; y: 'start' | 'end' | null } {
  return {
    x: handle.includes('w') ? 'start' : handle.includes('e') ? 'end' : null,
    y: handle.includes('n') ? 'start' : handle.includes('s') ? 'end' : null,
  };
}

export function snapResize(
  box: Bounds,
  handle: ResizeHandle,
  targets: readonly Bounds[],
  threshold: number = SNAP_THRESHOLD,
): ResizeSnap {
  if (targets.length === 0 || threshold <= 0) return { box, guides: [] };
  const sides = edgeSides(handle);
  const next: Bounds = { ...box };
  const guides: SnapGuide[] = [];

  // 横轴：只在左/右边在动时吸
  if (sides.x !== null) {
    const edge = sides.x === 'start' ? box.x : box.x + box.width;
    let best: { delta: number; at: number; from: number; to: number } | null = null;
    for (const target of targets) {
      for (const [at, ty] of [
        [target.x, target.y],
        [target.x + target.width / 2, target.y],
        [target.x + target.width, target.y],
      ] as Array<[number, number]>) {
        const delta = at - edge;
        if (Math.abs(delta) > threshold) continue;
        if (best !== null && Math.abs(delta) >= Math.abs(best.delta)) continue;
        best = { delta, at, from: Math.min(box.y, ty), to: Math.max(box.y + box.height, ty + target.height) };
      }
    }
    if (best !== null) {
      if (sides.x === 'start') {
        next.x = best.at;
        next.width = Math.max(0, box.width - best.delta);
      } else {
        next.width = Math.max(0, box.width + best.delta);
      }
      guides.push({ axis: 'x', at: best.at, from: best.from, to: best.to });
    }
  }

  // 纵轴
  if (sides.y !== null) {
    const edge = sides.y === 'start' ? box.y : box.y + box.height;
    let best: { delta: number; at: number; from: number; to: number } | null = null;
    for (const target of targets) {
      for (const [at, tx] of [
        [target.y, target.x],
        [target.y + target.height / 2, target.x],
        [target.y + target.height, target.x],
      ] as Array<[number, number]>) {
        const delta = at - edge;
        if (Math.abs(delta) > threshold) continue;
        if (best !== null && Math.abs(delta) >= Math.abs(best.delta)) continue;
        best = { delta, at, from: Math.min(box.x, tx), to: Math.max(box.x + box.width, tx + target.width) };
      }
    }
    if (best !== null) {
      if (sides.y === 'start') {
        next.y = best.at;
        next.height = Math.max(0, box.height - best.delta);
      } else {
        next.height = Math.max(0, box.height + best.delta);
      }
      guides.push({ axis: 'y', at: best.at, from: best.from, to: best.to });
    }
  }

  if (next.width < EPSILON || next.height < EPSILON) return { box, guides: [] };
  return { box: next, guides };
}
