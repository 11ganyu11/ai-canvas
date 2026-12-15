import { describe, expect, it } from 'vitest';
import {
  MINIMAP_HEIGHT,
  MINIMAP_WIDTH,
  computeMinimap,
  minimapDragToViewport,
  minimapPointToViewport,
} from './minimap';
import type { CanvasElement, ConnectorElement, ShapeElement, Viewport } from '../types/canvas';

const META = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(id: string, x: number, y: number, width = 160, height = 60, fill?: string): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rounded',
    x,
    y,
    width,
    height,
    rotation: 0,
    text: id,
    z: 1,
    style: fill === undefined ? {} : { fill },
    meta: META,
  };
}

function conn(id: string, from: string, to: string): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: from, anchor: 'right' },
    to: { kind: 'element', elementId: to, anchor: 'left' },
    routing: 'elbow',
    label: '',
    z: 0,
    style: {},
    meta: META,
  };
}

describe('minimap · 小地图投影与导航反算', () => {
  const viewport: Viewport = { x: 0, y: 0, zoom: 1 };
  const canvasSize = { width: 800, height: 600 };

  it('将节点、连线和当前视口框完整投影在小地图可视范围内', () => {
    const els: CanvasElement[] = [
      shape('a', 100, 100, 160, 60, '#1e293b'),
      shape('b', 1200, 800, 160, 60, '#f1f5fb'),
      conn('c1', 'a', 'b'),
    ];
    const layout = computeMinimap(els, viewport, canvasSize, new Set(['a']));

    expect(layout.nodes).toHaveLength(2);
    expect(layout.edges).toHaveLength(1);
    expect(layout.nodes[0]?.fill).toBe('#1e293b');
    expect(layout.nodes[0]?.selected).toBe(true);
    expect(layout.nodes[1]?.selected).toBe(false);

    for (const node of layout.nodes) {
      expect(node.x).toBeGreaterThanOrEqual(0);
      expect(node.y).toBeGreaterThanOrEqual(0);
      expect(node.x + node.width).toBeLessThanOrEqual(MINIMAP_WIDTH);
      expect(node.y + node.height).toBeLessThanOrEqual(MINIMAP_HEIGHT);
    }
    expect(layout.viewportRect.width).toBeGreaterThanOrEqual(12);
    expect(layout.viewportRect.height).toBeGreaterThanOrEqual(8);
  });

  it('空画布也能稳定生成包含视口框的小地图，不出现 NaN 或 Infinity', () => {
    const layout = computeMinimap([], viewport, canvasSize);
    expect(layout.nodes).toEqual([]);
    expect(Number.isFinite(layout.scale)).toBe(true);
    expect(layout.scale).toBeGreaterThan(0);
    expect(layout.viewportRect.width).toBeGreaterThan(0);
  });

  it('点击小地图上某个节点位置时，反算出的新视口精确让该节点居中', () => {
    const target = shape('far', 2000, 1400, 200, 80);
    const layout = computeMinimap([target], viewport, canvasSize);
    const node = layout.nodes[0]!;
    const clickPoint = { x: node.x + node.width / 2, y: node.y + node.height / 2 };

    const next = minimapPointToViewport(clickPoint, layout, 1.5, canvasSize);
    const centerWorldX = next.x + canvasSize.width / (2 * next.zoom);
    const centerWorldY = next.y + canvasSize.height / (2 * next.zoom);

    expect(centerWorldX).toBeCloseTo(2100, 1);
    expect(centerWorldY).toBeCloseTo(1440, 1);
    expect(next.zoom).toBe(1.5);
  });

  it('拖动小地图视口框按 scale 等比平移世界视口坐标', () => {
    const layout = computeMinimap([shape('a', 0, 0), shape('b', 1600, 1200)], viewport, canvasSize);
    const moved = minimapDragToViewport({ x: 100, y: 50, zoom: 0.8 }, 20, -10, layout);
    expect(moved.x).toBeCloseTo(100 + 20 / layout.scale, 4);
    expect(moved.y).toBeCloseTo(50 - 10 / layout.scale, 4);
    expect(moved.zoom).toBe(0.8);
  });
});
