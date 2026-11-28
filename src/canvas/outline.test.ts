import { describe, expect, it } from 'vitest';
import { aimAtOutline, outlineKindOf, projectOntoOutline } from './outline';
import { assignEndpoints } from './anchor-spread';
import type { CanvasElement, ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, kind: ShapeElement['shape'], x = 0, y = 0, w = 100, h = 60): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: kind,
    x,
    y,
    width: w,
    height: h,
    rotation: 0,
    text: '',
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

const BOX = { x: 0, y: 0, width: 100, height: 60 };
const EL = shape('e', 'ellipse');

describe('projectOntoOutline · 锚点要落在形状上，不是包围盒上', () => {
  it('矩形不必收 —— 包围盒就是它的边', () => {
    const rect = shape('r', 'rect');
    expect(outlineKindOf(rect)).toBe('box');
    expect(projectOntoOutline(BOX, rect, { x: 25, y: 0 })).toEqual({ x: 25, y: 0 });
  });

  it('椭圆上边偏左的点，收回到椭圆本身上', () => {
    // 盒心 (50,30)，点 (25,0)：方向 (-0.5,-1)，|u| = 1.118 → 收缩到 0.894
    const p = projectOntoOutline(BOX, EL, { x: 25, y: 0 });
    expect(p.x).toBeCloseTo(27.639, 2);
    expect(p.y).toBeCloseTo(3.167, 2);
    // 落在椭圆上：((x-cx)/a)² + ((y-cy)/b)² = 1
    const l = ((p.x - 50) / 50) ** 2 + ((p.y - 30) / 30) ** 2;
    expect(l).toBeCloseTo(1, 6);
  });

  it('正上方的点本来就在椭圆上，一动不动', () => {
    expect(projectOntoOutline(BOX, EL, { x: 50, y: 0 })).toEqual({ x: 50, y: 0 });
  });

  it('菱形：每条边都在包围盒里面，偏一点就要往里收', () => {
    const d = shape('d', 'diamond', 0, 0, 100, 100);
    const p = projectOntoOutline(
      { x: 0, y: 0, width: 100, height: 100 },
      d,
      { x: 25, y: 0 },
    );
    expect(p.x).toBeCloseTo(33.33, 1);
    expect(p.y).toBeCloseTo(16.67, 1);
    // 菱形的判据：|dx|/a + |dy|/b = 1
    expect(Math.abs(p.x - 50) / 50 + Math.abs(p.y - 50) / 50).toBeCloseTo(1, 6);
  });

  it('菱形四个中点（上下左右顶点）不动', () => {
    const d = shape('d', 'diamond', 0, 0, 100, 100);
    const big = { x: 0, y: 0, width: 100, height: 100 };
    expect(projectOntoOutline(big, d, { x: 50, y: 0 })).toEqual({ x: 50, y: 0 });
    expect(projectOntoOutline(big, d, { x: 0, y: 50 })).toEqual({ x: 0, y: 50 });
  });

  it('三角形：偏出顶点的点收到斜边上', () => {
    const t = shape('t', 'triangle', 0, 0, 100, 100);
    const p = projectOntoOutline({ x: 0, y: 0, width: 100, height: 100 }, t, { x: 75, y: 0 });
    expect(p.x).toBeCloseTo(62.5, 1);
    expect(p.y).toBeCloseTo(25, 1);
  });

  it('零尺寸的盒子不做除法', () => {
    const empty = { x: 0, y: 0, width: 0, height: 0 };
    const p = projectOntoOutline(empty, EL, { x: 10, y: 10 });
    expect(p).toEqual({ x: 10, y: 10 });
  });

  it('比中心还靠里的点原样返回（它本来就在形状内部）', () => {
    const p = projectOntoOutline(BOX, EL, { x: 49, y: 29 });
    expect(p).toEqual({ x: 49, y: 29 });
  });
});

describe('assignEndpoints · 椭圆上的两条线不会悬在包围盒角上', () => {
  const ellipse: ShapeElement = {
    id: 'el',
    type: 'shape',
    shape: 'ellipse',
    x: 0,
    y: 100,
    width: 200,
    height: 120,
    rotation: 0,
    text: '圆',
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  } as ShapeElement;

  const lookup = (id: string): CanvasElement | undefined =>
    id === 'el' ? ellipse : id === 'a' || id === 'b' ? shape(id, 'rect', id === 'a' ? 0 : 160, 0, 40, 40) : undefined;

  it('两个目标都在椭圆左边，两个落点都在椭圆的轮廓上', () => {
    const connectors = ['a', 'b'].map((id) => ({
      id: `c-${id}`,
      type: 'connector' as const,
      from: { kind: 'element' as const, elementId: id, anchor: 'auto' as const },
      to: { kind: 'element' as const, elementId: 'el', anchor: 'auto' as const },
      routing: 'elbow' as const,
      label: '',
      z: 2,
      style: {},
      meta: { createdAt: AT, updatedAt: AT },
    }));
    const ends = assignEndpoints(connectors, lookup);
    const first = ends.get('c-a');
    const second = ends.get('c-b');
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    for (const point of [first!.end, second!.end]) {
      const l = ((point.x - 100) / 100) ** 2 + ((point.y - 160) / 60) ** 2;
      expect(l).toBeCloseTo(1, 6);
      expect(point.y).toBeLessThan(160);
    }
    // 两条线的落点不同（分散仍然有效）
    expect(first!.end.x).not.toBeCloseTo(second!.end.x, 2);
  });
});
describe('aimAtOutline · 直线也要停在轮廓上（不是包围盒上）', () => {
  const ellipse = { ...EL, x: 100, y: 0, width: 100, height: 60 };

  it('正对着椭圆的左顶点：停在顶点外 2px', () => {
    const p = aimAtOutline({ x: 0, y: 30 }, ellipse);
    expect(p).not.toBeNull();
    expect(p!.x).toBeCloseTo(98, 6);
    expect(p!.y).toBeCloseTo(30, 6);
  });

  it('斜着看过去：落在椭圆上，而不是包围盒的角上', () => {
    const p = aimAtOutline({ x: 0, y: 0 }, ellipse);
    expect(p).not.toBeNull();
    // 在轮廓上（往外让了 2px，所以 <1 一点点）
    const cx = 150;
    const cy = 30;
    const l = ((p!.x - cx) / 50) ** 2 + ((p!.y - cy) / 30) ** 2;
    expect(l).toBeGreaterThan(0.95);
    expect(l).toBeLessThan(1.1);
    // 包围盒的角是 (100,0)：真正的落点比它更靠里（椭圆是内切的）
    expect(p!.x).toBeGreaterThan(100);
    expect(p!.y).toBeGreaterThan(0);
  });

  it('矩形没有额外收缩，只让出那个空隙', () => {
    const rect = shape('r', 'rect', 100, 0, 100, 60);
    const p = aimAtOutline({ x: 0, y: 30 }, rect);
    expect(p!.x).toBeCloseTo(98, 6);
    expect(p!.y).toBeCloseTo(30, 6);
  });

  it('起点就在盒心附近时不给点（调用方退回原端点）', () => {
    expect(aimAtOutline({ x: 150, y: 30 }, ellipse)).toBeNull();
  });
});
