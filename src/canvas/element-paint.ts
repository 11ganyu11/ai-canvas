import type { CSSProperties } from 'react';

import type { ElementStyle } from '../types/canvas';

/**
 * 把 `ElementStyle` 翻成**外观**（给渲染层用）。
 *
 * 为什么单独一个文件：`fill` / `stroke` / `strokeWidth` 这几个字段在契约里
 * 从 v1 就有，但渲染层一直没读 —— 存进去了、看不见，等于不存在
 * （CONTRACT v2.19 记过同一个坑：有字段没读，和没这个字段一样糟）。
 *
 * 这里只管「DOM 画的那几种元素」（文本、便签、矩形、圆角矩形）：
 * 菱形/三角形/六边形/圆柱是用 SVG 画的，走 CSS 变量 `--el-fill` / `--el-stroke`，
 * 所以这里同时把变量挂上去，渲染层不用关心是哪种画法。
 */
export interface ElementPaintOptions {
  /**
   * 菱形/三角形/六边形/圆柱这类 SVG 轮廓图形：
   * 外层 div 必须保持透明无边框，只挂 `--el-*` CSS 变量给内部 SVG，
   * 不能输出内联 `background`/`border*`，否则内联样式优先级高于 CSS 会透出一层矩形方框。
   */
  svgShape?: boolean;
}

export function elementPaintStyle(
  style: ElementStyle | undefined,
  options?: ElementPaintOptions,
): CSSProperties {
  if (style === undefined) return {};
  const svgShape = options?.svgShape === true;
  const paint: CSSProperties & Record<string, string | number | undefined> = {};
  if (style.fill !== undefined) {
    if (!svgShape) paint.background = style.fill;
    paint['--el-fill'] = style.fill;
  }
  if (style.stroke !== undefined) {
    if (!svgShape) paint.borderColor = style.stroke;
    paint['--el-stroke'] = style.stroke;
  }
  if (style.strokeWidth !== undefined) {
    // 宽度给 0 等于「要边框但看不见」，那不如明确成没有边框。
    if (style.strokeWidth <= 0) {
      if (!svgShape) paint.borderStyle = 'none';
      paint['--el-stroke-width'] = 0;
    } else {
      if (!svgShape) {
        paint.borderStyle = style.strokeStyle ?? 'solid';
        paint.borderWidth = style.strokeWidth;
      }
      paint['--el-stroke-width'] = style.strokeWidth;
    }
  } else if (style.strokeStyle !== undefined && !svgShape) {
    paint.borderStyle = style.strokeStyle;
  }
  if (style.strokeStyle !== undefined) {
    paint['--el-stroke-dasharray'] =
      style.strokeStyle === 'dashed' ? '7 5' : style.strokeStyle === 'dotted' ? '2 4' : 'none';
  }
  return paint as CSSProperties;
}
