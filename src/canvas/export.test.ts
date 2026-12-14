import { describe, expect, it } from 'vitest';
import { escapeXml, exportFileName, exportBounds, pickExportElements, subsetDoc, toJson, toSvg } from './export';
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
    // 箭头是自己算的三角形，不是 <marker>（marker 的视口会把三角形裁掉一半）
    expect(out.svg).toMatch(/<path d="M [\d.]+ [\d.]+ L [\d.]+ [\d.]+ L [\d.]+ [\d.]+ Z" fill="#8b97a8"\/>/u);
    expect(out.svg).not.toContain('marker-end');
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
    const svg = toSvg(doc([a, b, c])).svg;
    expect(svg).not.toContain('marker-end');
    // 没有箭头时不该多出三角形：只剩那条线的 path
    expect(svg.match(/<path /gu)?.length).toBe(svg.match(/fill="none" stroke="#8b97a8"/gu)?.length);
  });

  it('连线标签、虚线样式与直线双箭头都能正确导出', () => {
    const a = shape('a', { x: 0, y: 0 });
    const b = shape('b', { x: 300, y: 0 });
    const c = {
      id: 'c1',
      type: 'connector',
      from: { kind: 'element', elementId: 'a', anchor: 'right' },
      to: { kind: 'element', elementId: 'b', anchor: 'left' },
      routing: 'straight',
      label: '校验 & 放行',
      z: 9,
      style: { strokeStyle: 'dashed', arrowStart: true, arrowEnd: true },
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
    } as CanvasElement;
    const svg = toSvg(doc([a, b, c])).svg;
    expect(svg).toContain('stroke-dasharray="7 5"');
    expect(svg).toContain('校验 &amp; 放行');
    // 线身 1 条 + 起点箭头 1 条 + 终点箭头 1 条
    expect(svg.match(/<path /gu)?.length).toBe(3);
  });

  it('几何元素的旋转、透明度、自定义圆角、水平对齐与背景色转义全部保留', () => {
    const box = shape('a', {
      x: 10,
      y: 20,
      width: 120,
      height: 60,
      rotation: 30,
      text: '左对齐文字',
      style: { opacity: 0.6, cornerRadius: 16, textAlign: 'left' },
    });
    const svg = toSvg(doc([box]), { background: '#fff" onload="evil()' }).svg;
    expect(svg).toContain('transform="rotate(30 70 50)"');
    expect(svg).toContain('opacity="0.6"');
    expect(svg).toContain('rx="16"');
    expect(svg).toContain('text-anchor="start"');
    expect(svg).toContain('fill="#fff&quot; onload=&quot;evil()"');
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
describe('pickExportElements · 只导出选中的那几块', () => {
  const line = (id: string, from: string, to: string, over: Partial<CanvasElement> = {}): CanvasElement =>
    ({
      id,
      type: 'connector',
      from: { kind: 'element', elementId: from, anchor: 'bottom' },
      to: { kind: 'element', elementId: to, anchor: 'top' },
      routing: 'orthogonal',
      label: '',
      z: 9,
      style: {},
      meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
      ...over,
    }) as CanvasElement;

  const all = (): CanvasElement[] => [
    shape('a', { z: 1 }),
    shape('b', { z: 2 }),
    shape('c', { z: 3 }),
    line('ab', 'a', 'b'),
    line('bc', 'b', 'c'),
  ];

  it('选中两个就只给这两个', () => {
    expect(pickExportElements(all(), ['a', 'b']).map((el) => el.id)).toEqual(['a', 'b', 'ab']);
  });

  it('两端都在选中集里的连线自动带上 —— 只导出两个框不导出它们之间的线，图就读不懂了', () => {
    const ids = pickExportElements(all(), ['a', 'b']).map((el) => el.id);
    expect(ids).toContain('ab');
  });

  it('只选中连线本身、两端没选：不要它（画出来是塌在原点的一条线）', () => {
    expect(pickExportElements(all(), ['ab']).map((el) => el.id)).toEqual([]);
  });

  it('两端只有一端被选中，连线也不要', () => {
    expect(pickExportElements(all(), ['b']).map((el) => el.id)).toEqual(['b']);
  });

  it('保持 z 顺序，和画布上的叠放一致', () => {
    // a、b、c 都选中时两条线都画得出来（a-b、b-c），所以这是一次「全部」导出
    expect(pickExportElements(all(), ['c', 'a', 'b']).map((el) => el.id)).toEqual([
      'a',
      'b',
      'c',
      'ab',
      'bc',
    ]);
  });

  it('选中顺序不影响结果 —— 导出的是集合，不是队列', () => {
    const forward = pickExportElements(all(), ['a', 'b', 'c']).map((el) => el.id);
    const backward = pickExportElements(all(), ['c', 'b', 'a']).map((el) => el.id);
    expect(backward).toEqual(forward);
  });

  it('不认识 id 直接忽略，不抛', () => {
    expect(pickExportElements(all(), ['nope', 'a']).map((el) => el.id)).toEqual(['a']);
  });

  it('空选中就是空，不悄悄退回整张画布', () => {
    expect(pickExportElements(all(), [])).toEqual([]);
  });

  it('两端是固定坐标点的连线，选中了就能单独导出', () => {
    const free = line('free', '', '', {
      from: { kind: 'point', x: 10, y: 10 },
      to: { kind: 'point', x: 90, y: 10 },
      z: 5,
    });
    expect(pickExportElements([free], ['free']).map((el) => el.id)).toEqual(['free']);
  });
});

describe('subsetDoc · 导出的 JSON 还能整份导回来', () => {
  it('标题上标出这是选中部分，schemaVersion 和 viewport 原样带着', () => {
    const base = doc([shape('a'), shape('b')]);
    const sub = subsetDoc(base, ['a']);
    expect(sub.title).toContain('选中');
    expect(sub.schemaVersion).toBe(base.schemaVersion);
    expect(sub.viewport).toEqual(base.viewport);
    expect(sub.elements.map((el) => el.id)).toEqual(['a']);
  });

  it('导出的 SVG 只包含选中元素的文字', () => {
    const base = doc([shape('a', { text: '保留' }), shape('b', { text: '丢掉' })]);
    const svg = toSvg(subsetDoc(base, ['a'])).svg;
    expect(svg).toContain('保留');
    expect(svg).not.toContain('丢掉');
  });
});

describe('toSvg · 样式是用户数据，得当成数据用', () => {
  it('style 里的引号和尖括号不会结束属性', () => {
    const evil = shape('s1', {
      style: { fill: 'red" onload="alert(1)', stroke: '"/><script>alert(1)</script>' },
    });
    const svg = toSvg(doc([evil])).svg;
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&quot;');
  });

  it('便签用自己的底色，不再写死黄', () => {
    const note = { ...shape('n1'), type: 'note', style: { fill: '#ffffff', stroke: '#333333' } } as CanvasElement;
    const svg = toSvg(doc([note])).svg;
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('stroke="#333333"');
  });

  it('连线的颜色和线宽跟着自己的样式走', () => {
    const connector = {
      ...shape('c1'),
      type: 'connector',
      from: { kind: 'element', elementId: 's1', anchor: 'auto' },
      to: { kind: 'element', elementId: 's2', anchor: 'auto' },
      routing: 'straight',
      label: '',
      style: { stroke: '#ff0000', strokeWidth: 3 },
    } as CanvasElement;
    const svg = toSvg(doc([shape('s1'), shape('s2', { x: 300 }), connector])).svg;
    expect(svg).toContain('stroke="#ff0000"');
    expect(svg).toContain('stroke-width="3"');
  });

  it('两端都是自由坐标的连线也要画出来，不能整条消失', () => {
    const free = {
      ...shape('c1'),
      type: 'connector',
      from: { kind: 'point', x: 10, y: 10 },
      to: { kind: 'point', x: 90, y: 40 },
      routing: 'straight',
      label: '',
      style: {},
    } as CanvasElement;
    const svg = toSvg(doc([free])).svg;
    expect(svg.match(/<path /gu)?.length ?? 0).toBeGreaterThan(0);
  });
});
