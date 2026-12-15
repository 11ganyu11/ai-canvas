import { describe, expect, it } from 'vitest';
import { elementPaintStyle } from './element-paint';

describe('elementPaintStyle · DOM 图形与 SVG 异形区分外观输出', () => {
  it('普通 DOM 图形同时输出内联背景/边框和 CSS 变量', () => {
    const out = elementPaintStyle({ fill: '#eff6ff', stroke: '#3b82f6', strokeWidth: 2 }) as Record<string, unknown>;
    expect(out.background).toBe('#eff6ff');
    expect(out.borderColor).toBe('#3b82f6');
    expect(out.borderStyle).toBe('solid');
    expect(out.borderWidth).toBe(2);
    expect(out['--el-fill']).toBe('#eff6ff');
    expect(out['--el-stroke']).toBe('#3b82f6');
    expect(out['--el-stroke-width']).toBe(2);
  });

  it('SVG 异形（菱形/三角形/六边形/圆柱）只挂 CSS 变量，不输出外层矩形背景与边框', () => {
    const out = elementPaintStyle(
      { fill: '#eff6ff', stroke: '#3b82f6', strokeWidth: 2 },
      { svgShape: true },
    ) as Record<string, unknown>;
    expect(out.background).toBeUndefined();
    expect(out.borderColor).toBeUndefined();
    expect(out.borderStyle).toBeUndefined();
    expect(out.borderWidth).toBeUndefined();
    expect(out['--el-fill']).toBe('#eff6ff');
    expect(out['--el-stroke']).toBe('#3b82f6');
    expect(out['--el-stroke-width']).toBe(2);
  });

  it('SVG 异形 strokeWidth 为 0 时写入 --el-stroke-width: 0 且不写外层 borderStyle', () => {
    const out = elementPaintStyle({ strokeWidth: 0 }, { svgShape: true }) as Record<string, unknown>;
    expect(out.borderStyle).toBeUndefined();
    expect(out['--el-stroke-width']).toBe(0);
  });

  it('strokeStyle 虚线/点线对 DOM 图形输出 borderStyle，对 SVG 异形输出 --el-stroke-dasharray', () => {
    const domDashed = elementPaintStyle({ strokeWidth: 2, strokeStyle: 'dashed' }) as Record<string, unknown>;
    expect(domDashed.borderStyle).toBe('dashed');
    expect(domDashed['--el-stroke-dasharray']).toBe('7 5');

    const svgDotted = elementPaintStyle(
      { strokeWidth: 2, strokeStyle: 'dotted' },
      { svgShape: true },
    ) as Record<string, unknown>;
    expect(svgDotted.borderStyle).toBeUndefined();
    expect(svgDotted['--el-stroke-dasharray']).toBe('2 4');
  });
});
