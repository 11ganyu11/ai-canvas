import { boundsIntersect, getElementBounds, isConnector } from '../types/canvas';
import type { Bounds, CanvasElement, ElementId } from '../types/canvas';
import type { Point } from './viewport';

/**
 * 框选（marquee）。
 *
 * 「选择」模式下拖空白处画出的是一个选框，松手时选出所有**碰到**它的元素。
 * 放到 canvas 层而不是组件里，理由和 connector-path 一样：这是纯粹的几何判断，
 * 输入元素数组和矩形、输出 id 数组，能整段拿 JSON 测，也不需要 React 或 store。
 */

/**
 * 把「从哪拖到哪」变成左上角定点、宽高为正的矩形。
 *
 * 用户往哪个方向拖都是合法的，所以这里必须归一化 —— 直接拿两个点当 x/y 用，
 * 往左上拖会得到一个宽度为负的矩形，后面所有相交判断都会失效。
 */
export function normalizeRect(a: Point, b: Point): Bounds {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

/**
 * 连线的两端是不是都还解析得出来。
 *
 * 端点元素被删掉之后 `endpointPoint` 会退回 `(0, 0)`，于是这条线的包围盒塌成
 * 原点上的一个零面积盒子 —— 位置看着「合法」，实际画布上根本没有这条线。
 * 所以不能靠坐标判断孤儿，只能问「两端还在不在」。自由端点（`kind: 'point'`）
 * 永远是解析得出来的。
 */
function endsResolve(
  el: CanvasElement,
  lookup: (id: ElementId) => CanvasElement | undefined,
): boolean {
  if (!isConnector(el)) return true;
  return [el.from, el.to].every((end) => {
    if (end.kind === 'point') return true;
    const target = lookup(end.elementId);
    return target !== undefined && !isConnector(target);
  });
}

/**
 * 选出所有和 rect 相交的元素 id。
 *
 * 判定口径是**碰到就选**，不是「完全包住才选」—— 想把一个框住半个的图形一起挪走
 * 是常见操作，要求整个包住会让用户反复调整框的大小。
 *
 * 宽高都为 0（点了一下没拖动）返回空数组，而不是「全都选中」：那是「点空白处
 * 取消选中」这个既有行为的底座，弄错的话用户随手点一下就能选中整张画布。
 *
 * 返回顺序跟传入的 `elements` 一致 —— 选中集合的顺序是可见的（侧栏按顺序列），
 * 不该因为框选的方向不同而变。
 */
export function elementsInRect(
  elements: readonly CanvasElement[],
  rect: Bounds,
  lookup?: (id: ElementId) => CanvasElement | undefined,
): ElementId[] {
  if (rect.width <= 0 && rect.height <= 0) return [];

  const index = new Map(elements.map((el) => [el.id, el]));
  const find = lookup ?? ((id: ElementId) => index.get(id));

  const hits: ElementId[] = [];
  for (const el of elements) {
    if (!endsResolve(el, find)) continue;
    if (boundsIntersect(getElementBounds(el, find), rect)) hits.push(el.id);
  }
  return hits;
}
