import { describe, expect, it } from 'vitest';
import { escapeXml, exportFileName, exportBounds, toJson, toSvg } from './export';
import { createEmptyDoc, type CanvasDoc, type CanvasElement } from '../types/canvas';

const shape = (id: string, over: Partial<CanvasElement> = {}): CanvasElement =>
  ({
    id,
    type: 'shape',
    shape: 'rect',
    text: '节点',
    x: 0,
    y: 0,
    width: 120,
    height: 60,
    rotation: 0,
    z: 1,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    ...over,
  }) as CanvasElement;

const doc = (elements: CanvasElement[]): CanvasDoc => ({
  ...createEmptyDoc('d', '测试画布'),
  elements,
});

describe('escapeXml · 用户随手打的字符不能把 SVG 弄坏', () => {
  it('五个特殊字符都转义', () => {
    expect(escapeXml('a&b<c>d"e')).toBe('a&amp;b&lt;c&gt;d&quot;e');
  });

  it('普通中文原样返回', () => {
    expect(escapeXml('开始')).toBe('开始');
  });
});

describe('toSvg · 导出的是一张完整的图', () => {
  it('空画布也能导出，不会算出 0 宽高', () => {
    const out = toSvg(doc([]));
    expect(out.width).toBeGreaterThan(0);
    expect(out.height).toBeGreaterThan(0);
    expect(out.svg.startsWith('<svg')).toBe(true);
  });

  it('外面留了白边，内容不会贴着边', () => {
    const out = toSvg(doc([shape('a')]));
    expect(out.width).toBe(120 + 40 * 2);
    expect(out.height).toBe(60 + 40 * 2);
    expect(out.origin).toEqual({ x: -40, y: -40 });
  });

  it('每个形状都画成 SVG 图元（不是一层 <div>）', () => {
    const out = toSvg(
      doc([
        shape('a'),
        shape('b', { shape: 'ellipse' }),
        shape('c', { shape: 'diamond' }),
        shape('d', { shape: 'rounded' }),
        shape('e', { shape: 'triangle' }),
        shape('f', { shape: 'hexagon' }),
        shape('g', { shape: 'cylinder' }),
      ]),
    );
    expect(out.svg).toContain('<rect');
    expect(out.svg).toContain('<ellipse');
    expect(out.svg).toContain('<polygon');
  });

  it('文字进得去，而且转了义', () => {
    const out = toSvg(doc([shape('a', { text: '开始 & 结束' })]));
    expect(out.svg).toContain('开始 &amp; 结束');
  });

  it('便签有自己的底色', () => {
    const note = { ...shape('n'), type: 'note' } as CanvasElement;
    expect(toSvg(doc([note])).svg).toContain('#fef9c3');
  });

  it('连线画成 path，带箭头', () => {
    const a = shape('a');
    const b = shape('b', { x: 300 } as Partial<CanvasElement>);
    const c = {
      id: 'c1',
      type: 'connector',
      from: { kind: 'element', elementId: 'a', anchor: 'right' },
      to: { kind: 'element', elementId: 'b', anchor: 'left' },
      routing: 'elbow',
      label: '',
      z: 9,
      style: {},
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as CanvasElement;
    const out = toSvg(doc([a, b, c]));
    expect(out.svg).toContain('<path');
    expect(out.svg).toContain('marker-end');
  });

  it('连线设了无箭头就不画箭头', () => {
    const a = shape('a');
    const b = shape('b', { x: 300 } as Partial<CanvasElement>);
    const c = {
      id: 'c1',
      type: 'connector',
      from: { kind: 'element', elementId: 'a', anchor: 'right' },
      to: { kind: 'element', elementId: 'b', anchor: 'left' },
      routing: 'elbow',
      label: '',
      z: 9,
      style: { arrowEnd: false },
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as CanvasElement;
    expect(toSvg(doc([a, b, c])).svg).not.toContain('marker-end="url(#export-arrow)"');
  });
});

describe('toJson · 导出的就是数据本身', () => {
  it('导回去能解析成同一张画布', () => {
    const source = doc([shape('a')]);
    expect(JSON.parse(toJson(source))).toEqual(source);
  });
});

describe('exportFileName · 一次导好几份时分得清', () => {
  it('带标题和日期', () => {
    expect(exportFileName('用户登录流程', 'svg', new Date(2026, 10, 26))).toBe('用户登录流程-20261126.svg');
  });

  it('标题里的路径符号要换掉，不然存不下来', () => {
    expect(exportFileName('a/b:c*?', 'json', new Date(2026, 0, 2))).toBe('a-b-c--20260102.json');
  });

  it('没标题时给个兜底名', () => {
    expect(exportFileName('   ', 'png', new Date(2026, 0, 2))).toBe('canvas-20260102.png');
  });
});

describe('exportBounds', () => {
  it('空画布给零面积而不是抛异常', () => {
    expect(exportBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});