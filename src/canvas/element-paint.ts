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
export function elementPaintStyle(style: ElementStyle | undefined): CSSProperties {
  if (style === undefined) return {};
  const paint: CSSProperties & Record<string, string | number | undefined> = {};
  if (style.fill !== undefined) {
    paint.background = style.fill;
    paint['--el-fill'] = style.fill;
  }
  if (style.stroke !== undefined) {
    paint.borderColor = style.stroke;
    paint['--el-stroke'] = style.stroke;
  }
  if (style.strokeWidth !== undefined) {
    // 宽度给 0 等于「要边框但看不见」，那不如明确成没有边框。
    if (style.strokeWidth <= 0) {
      paint.borderStyle = 'none';
    } else {
      paint.borderStyle = 'solid';
      paint.borderWidth = style.strokeWidth;
      paint['--el-stroke-width'] = style.strokeWidth;
    }
  }
  return paint as CSSProperties;
}
