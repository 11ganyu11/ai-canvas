import type { Bounds } from '../types/canvas';

/**
 * 拖动控制点改大小。
 *
 * 放在 canvas 层，理由和 connector-path / marquee 一样：输入一个盒子和一次位移，
 * 输出一个新盒子，纯几何、能整段拿 JSON 测，不需要 React 或 store。
 */

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

/**
 * 八个把手，顺序是「从左上角顺时针」—— 渲染时直接按这个顺序排，
 * 顺序固定了样式里的定位才好写。
 */
export const RESIZE_HANDLES: readonly ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/**
 * 元素的最小尺寸。
 *
 * 不是为了好看：宽高一旦变成 0 或负数，元素就再也点不到、也拖不回来了，
 * 用户只能靠撤销救。所以宁可停在 20，也不让它翻面。
 */
export const MIN_ELEMENT_SIZE = 20;

export interface ResizeOptions {
  /** 最小边长，默认 `MIN_ELEMENT_SIZE`。 */
  minSize?: number;
  /** 按住 Shift：锁住原来的宽高比。 */
  keepAspect?: boolean;
}

/**
 * 把手名字里有没有某个方向。
 *
 * `'nw'` 含 n 和 w，`'n'` 只含 n，`'e'` 只含 e —— 用字符包含判断就够了，
 * 而且以后加对角把手（`'nne'` 之类）不用改这里。
 */
function movesLeft(handle: ResizeHandle): boolean {
  return handle.includes('w');
}
function movesRight(handle: ResizeHandle): boolean {
  return handle.includes('e');
}
function movesTop(handle: ResizeHandle): boolean {
  return handle.includes('n');
}
function movesBottom(handle: ResizeHandle): boolean {
  return handle.includes('s');
}

/**
 * 按把子和位移算新盒子。
 *
 * 关键规矩只有一条：**对面的那条边/那个角不动**。拖右下角是左上角钉住，
 * 拖上边是下边钉住 —— 用户是按着一条边在拉，别的地方跟着跑会很难受。
 */
export function resizeBounds(
  start: Bounds,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: ResizeOptions = {},
): Bounds {
  const minSize = Math.max(1, options.minSize ?? MIN_ELEMENT_SIZE);

  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;

  if (movesLeft(handle)) left += dx;
  if (movesRight(handle)) right += dx;
  if (movesTop(handle)) top += dy;
  if (movesBottom(handle)) bottom += dy;

  // 先按最小值夹住：拖过头时把【被拖动的那条边】顶回去，对边始终不动。
  if (right - left < minSize) {
    if (movesLeft(handle)) left = right - minSize;
    else right = left + minSize;
  }
  if (bottom - top < minSize) {
    if (movesTop(handle)) top = bottom - minSize;
    else bottom = top + minSize;
  }

  if (options.keepAspect === true && start.width > 0 && start.height > 0) {
    const ratio = start.width / start.height;
    const width = right - left;
    const height = bottom - top;
    // 哪一维动得多，就听哪一维的 —— 拖右边时横向动得多，比例该由宽度定。
    const widthDriven = Math.abs(width - start.width) >= Math.abs(height - start.height);
    const nextWidth = widthDriven ? width : height * ratio;
    const nextHeight = widthDriven ? width / ratio : height;

    if (movesLeft(handle)) left = right - nextWidth;
    else right = left + nextWidth;

    if (movesTop(handle)) top = bottom - nextHeight;
    else if (movesBottom(handle)) bottom = top + nextHeight;
    else {
      // 只拖左右时高度是算出来的，从上边往下长，别让元素整体往上飘。
      top = start.y;
      bottom = top + nextHeight;
    }
  }

  const width = Math.max(minSize, right - left);
  const height = Math.max(minSize, bottom - top);

  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
  };
}
