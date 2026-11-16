/* ============================================================================
 * 新建元素该落在哪 —— 给工具栏按钮找一个空位
 * ============================================================================
 * 一句话：从视口正中间开始，如果那块地方已经被占了，就斜着往右下让一步，
 * 一直让到不压住任何已有元素为止。
 *
 * 为什么要有这个：连点三次「矩形 / 椭圆 / 菱形」，三个元素会精确重叠在同一
 * 个坐标上（它们都落在视口中心）。用户只看得见最上面那个，会以为按钮坏了。
 * 错开一点点，三个都看得见，还不用手动拖。
 *
 * 纯函数：给它尺寸、中心、现有元素，返回一个坐标。不碰 store、不碰 DOM，
 * 所以可以直接写测试断言数字（和 connectorPath / connectorLabelPoint 同构）。
 * ========================================================================== */
import { boundsIntersect, isGeometric, type CanvasElement, type Bounds } from '../types/canvas';
import type { Point, Size } from './viewport';

/** 每让一步挪多远。比元素之间的常规间距小 —— 能分开就行，别把元素甩得老远。 */
export const PLACEMENT_STEP = 28;

/** 最多让多少步。到顶了就认命返回最后一个候选位置，绝不返回 undefined。 */
export const PLACEMENT_TRIES = 40;

/**
 * 给一块 `size` 大的新元素找一个中心在 `center` 附近的空位。
 *
 * - 空闲就正好落在中心（减掉自身一半宽高，让中心对准中心）
 * - 被占就斜着往右下挪 `step`，再试一次
 * - 连线不参与占位：它的位置由两端元素算出来，不是一块地皮
 * - 返回整数像素 —— 画布上不该出现 320.1 这种坐标
 */
export function findFreeSpot(
  size: Size,
  center: Point,
  elements: readonly CanvasElement[],
  step = PLACEMENT_STEP,
  tries = PLACEMENT_TRIES,
): Point {
  const taken: Bounds[] = [];
  for (const el of elements) {
    if (!isGeometric(el)) continue;
    taken.push({ x: el.x, y: el.y, width: el.width, height: el.height });
  }

  let x = center.x - size.width / 2;
  let y = center.y - size.height / 2;

  for (let i = 0; i < tries; i += 1) {
    const box: Bounds = { x, y, width: size.width, height: size.height };
    const hits = taken.some((other) => boundsIntersect(box, other));
    if (!hits) break;
    x += step;
    y += step;
  }

  return { x: Math.round(x), y: Math.round(y) };
}
