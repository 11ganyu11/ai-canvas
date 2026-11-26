import type { ElementStyle } from '../types/canvas';

/**
 * 连线有没有方向 —— 这是画图时最容易被忽略、又最影响可读性的一个决定。
 *
 * - **箭头**（`end`）：有先后、有传递。「开始 → 判断 → 结束」是流程图，
 *   反过来读就不成立。
 * - **两头都有**（`both`）：双向关系，比如「互相依赖」「双向同步」。
 * - **光秃秃一根线**（`none`）：只表示「属于一起 / 有关联」，没有方向。
 *   组织结构图、分类归属、思维导图的分支都用它 —— 在分类树里给
 *   「水果 → 苹果」画个箭头，会让人以为苹果流向水果。
 *
 * 默认是 `end`：模型最常画的是流程图，画错方向的代价比多一个箭头大。
 */

export type ArrowMode = 'end' | 'both' | 'none';

export const ARROW_MODES: readonly ArrowMode[] = ['end', 'both', 'none'];

export const DEFAULT_ARROW_MODE: ArrowMode = 'end';

const LABELS: Record<ArrowMode, string> = {
  end: '单箭头（有先后顺序）',
  both: '双箭头（双向）',
  none: '无箭头（只是关联）',
};

export function isArrowMode(value: unknown): value is ArrowMode {
  return value === 'end' || value === 'both' || value === 'none';
}

/** 认不出来的一律按默认（单箭头）走 —— 少了箭头，流程图就读不通了。 */
export function normalizeArrowMode(value: unknown): ArrowMode {
  return isArrowMode(value) ? value : DEFAULT_ARROW_MODE;
}

/** 从样式读回当前是哪一种。`arrowEnd: false` 就是「没有箭头」。 */
export function arrowModeOf(style: ElementStyle | undefined): ArrowMode {
  const end = style?.arrowEnd !== false;
  const start = style?.arrowStart === true;
  if (!end) return start ? 'both' : 'none';
  return start ? 'both' : 'end';
}

/** 转成要写进 `style` 的那两个字段。**两个都要写**：
 *  只写 `arrowEnd: false` 而把 `arrowStart` 留在原地，从「双箭头」切到
 *  「无箭头」时起点那只箭头会留下来。 */
export function arrowStyleOf(mode: ArrowMode): Pick<ElementStyle, 'arrowEnd' | 'arrowStart'> {
  switch (mode) {
    case 'none':
      return { arrowEnd: false, arrowStart: false };
    case 'both':
      return { arrowEnd: true, arrowStart: true };
    default:
      return { arrowEnd: true, arrowStart: false };
  }
}

export function describeArrowMode(mode: ArrowMode): string {
  return LABELS[mode];
}

export function nextArrowMode(mode: ArrowMode): ArrowMode {
  const index = ARROW_MODES.indexOf(mode);
  return ARROW_MODES[(index + 1) % ARROW_MODES.length]!;
}