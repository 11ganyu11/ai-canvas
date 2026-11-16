/* ============================================================================
 * 连线的 SVG path —— 从「两个端点」算出画得出来的 d 属性
 * ============================================================================
 * 连线元素自己没有几何（契约 §2-①）：它的位置由两端元素的 bounds 派生。
 * 所以这个函数是纯的：给两个世界坐标点 + 路由方式，返回一段 path 字符串。
 *
 * 数字统一四舍五入到 2 位。不这么做的话 path 里会出现
 * "M 199.99999999999997 200"，既难读又让快照比较变得脆弱。
 * ========================================================================== */
import type { AnchorSide, Bounds } from '../types/canvas';
import type { Point } from './viewport';

export type ConnectorRouting = 'straight' | 'orthogonal' | 'curve';

/**
 * 从 A 连到 B，该从各自的哪条边出去。
 *
 * 为什么需要它：`endpointPoint()` 对 `anchor: 'auto'`（以及不写 anchor）
 * 返回的是**盒子正中心**。从中心连到中心，线有半截埋在盒子里、还得从
 * 中间那张图上穿过去 —— 用户看到的是「线从框里长出来又扎进下一个框」。
 *
 * 规则就是「朝着对方那条边」：主方向（|dy| >= |dx| 算竖向）决定用上下还是左右。
 * 相等时按竖向，只是为了让同样的输入永远给同样的答案。
 */
export function edgeAnchors(from: Bounds, to: Bounds): { from: AnchorSide; to: AnchorSide } {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);

  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
  }
  return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' };
}

/** 四舍五入到 2 位小数，再去掉多余的尾零。 */
function n(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 算出连线的 SVG path。
 *
 * - straight    : 两点一线
 * - orthogonal  : 拐一次直角。往 Y 方向走得多就在 Y 中点拐，否则在 X 中点拐；
 *                 两端已经对齐时退化成一条直线（画三段重叠的线看着会有毛刺）
 * - curve       : 三次贝塞尔，控制点沿主轴推出距离的 40%
 */
export function connectorPath(from: Point, to: Point, routing: ConnectorRouting = 'straight'): string {
  const x1 = n(from.x);
  const y1 = n(from.y);
  const x2 = n(to.x);
  const y2 = n(to.y);
  const start = `M ${x1} ${y1}`;
  const end = `${x2} ${y2}`;

  if (routing === 'curve') {
    const dx = x2 - x1;
    const dy = y2 - y1;
    // 沿主轴推出控制点：竖着连就推 y，横着连就推 x。
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const c1 = vertical ? { x: x1, y: n(y1 + dy * 0.4) } : { x: n(x1 + dx * 0.4), y: y1 };
    const c2 = vertical ? { x: x2, y: n(y2 - dy * 0.4) } : { x: n(x2 - dx * 0.4), y: y2 };
    return `${start} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end}`;
  }

  if (routing === 'orthogonal') {
    // 已经对齐就直接画一条，别输出三段重叠的路径。
    if (x1 === x2 || y1 === y2) return `${start} L ${end}`;

    if (Math.abs(y2 - y1) >= Math.abs(x2 - x1)) {
      const mid = n((y1 + y2) / 2);
      return `${start} L ${x1} ${mid} L ${x2} ${mid} L ${end}`;
    }
    const mid = n((x1 + x2) / 2);
    return `${start} L ${mid} ${y1} L ${mid} ${y2} L ${end}`;
  }

  return `${start} L ${end}`;
}

/**
 * 连线标签该画在哪。
 *
 * 为什么不直接用 SVG 的 `textPath` 把文字排在线上：文字会**沿着线的方向旋转**。
 * 竖着的连线一多，整张图的标签全是躺倒的，而且线正好从字中间穿过去。
 * 所以改成在两点中点的基础上，**朝线的侧方推出去一点**：
 * 竖着连往右推，横着连往上推 —— 这也是手绘流程图时的习惯。
 *
 * `orthogonal` 要特殊处理：两端不对齐时线会拐到「中段」去，而中段是一条
 * 横穿 midY 的横线（或竖穿 midX 的竖线）—— 正好压在「两点中点的侧方」上。
 * 这时候要让开的是**中段那条线**，不是两端连成的那条假想直线。
 * 两端已对齐时 orthogonal 退化成直线，照直连的规则走就行。
 */
export function connectorLabelPoint(
  from: Point,
  to: Point,
  offset = 12,
  routing: ConnectorRouting = 'straight',
): Point {
  const x = n((from.x + to.x) / 2);
  const y = n((from.y + to.y) / 2);
  const vertical = Math.abs(to.y - from.y) >= Math.abs(to.x - from.x);

  if (routing === 'orthogonal' && n(from.x) !== n(to.x) && n(from.y) !== n(to.y)) {
    // 中段的朝向和主轴垂直：竖着走的线，中段是横的。
    return vertical ? { x, y: n(y - offset) } : { x: n(x + offset), y };
  }

  return vertical ? { x: n(x + offset), y } : { x, y: n(y - offset) };
}
