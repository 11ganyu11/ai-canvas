import type { AnchorSide, Bounds } from '../types/canvas';

/**
 * 拖动连线时「这一端该贴到框的哪条边」。
 *
 * 用户抓住线往上一甩，意思是「这条线改从上面走」。要把它翻译成两个 anchor，
 * 唯一说得通的判据是：从盒子中心朝鼠标射一条线，先撞到哪条边就是哪条边。
 * 只看鼠标在盒子左上/右下那种象限判断是不行的 —— 宽扁的框里，鼠标明明在
 * 右上方，线却应该从右边出去（横着出去比竖着出去短），象限判断会给出「上」。
 *
 * 不返回 `'auto'`：拖动是**用户明确定边**的动作，写回 `'auto'` 等于让下一帧
 * 又按主轴猜一遍，手一松线就跳回原来的边，看起来像拖动没生效。
 */
export type FacingSide = Exclude<AnchorSide, 'auto'>;

/**
 * 从 `bounds` 的中心朝 `point` 射一条线，返回先撞到的那条边。
 * 点正好在中心时没有方向可言 —— 返回 `null`，让调用方保留原来的边。
 */
export function sideToward(bounds: Bounds, point: { x: number; y: number }): FacingSide | null {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const vx = point.x - cx;
  const vy = point.y - cy;
  if (vx === 0 && vy === 0) return null;
  // 零宽/零高的框（刚画出来还没长开）不能除出 Infinity —— 至少按 1 算，
  // 这样它仍然会给出一个确定的边，而不是 NaN 传下去把整条路径毁掉。
  const halfW = Math.max(1, bounds.width / 2);
  const halfH = Math.max(1, bounds.height / 2);
  const tx = vx === 0 ? Number.POSITIVE_INFINITY : halfW / Math.abs(vx);
  const ty = vy === 0 ? Number.POSITIVE_INFINITY : halfH / Math.abs(vy);
  if (tx < ty) return vx >= 0 ? 'right' : 'left';
  return vy >= 0 ? 'bottom' : 'top';
}

/** 把 `'auto'` 之类的锚点收成一个确定的边（渲染层已经替我们猜过一次时用）。 */
export function facingOf(anchor: AnchorSide | undefined): FacingSide {
  if (anchor === 'top' || anchor === 'right' || anchor === 'bottom' || anchor === 'left') return anchor;
  return 'bottom';
}

export interface RerouteSides {
  from: FacingSide;
  to: FacingSide;
}

/**
 * 一次拖动算两端：鼠标相对**每个**盒子各射一条线。
 *
 * 不是「鼠标在哪个框附近就改哪个框」：线是两头的，用户把线甩到两个框的上方，
 * 期待的是两头都从上面走。分开算两头，中间那一段自然就横在上面了。
 */
export function rerouteSides(
  fromBox: Bounds,
  toBox: Bounds,
  point: { x: number; y: number },
  fallback: RerouteSides,
): RerouteSides {
  return {
    from: sideToward(fromBox, point) ?? fallback.from,
    to: sideToward(toBox, point) ?? fallback.to,
  };
}