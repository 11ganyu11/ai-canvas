import { describe, expect, it } from 'vitest';
import { SPREAD_RATIO, assignEndpoints, spreadPoint } from './anchor-spread';
import type { AnchorSide, Bounds, ConnectorElement } from '../types/canvas';

const box = (x: number, y: number, width = 100, height = 60): Bounds => ({ x, y, width, height });

type LooseEnd =
  | { kind: 'element'; elementId: string; anchor?: AnchorSide }
  | { kind: 'point'; x: number; y: number };

const end = (raw: LooseEnd): ConnectorElement['from'] =>
  raw.kind === 'element' ? { kind: 'element', elementId: raw.elementId, anchor: raw.anchor ?? 'auto' } : raw;

const connector = (
  id: string,
  from: LooseEnd,
  to: LooseEnd,
): ConnectorElement => ({
  id,
  type: 'connector',
  from: end(from),
  to: end(to),
  routing: 'elbow',
  label: '',
  z: 10,
  style: {},
  meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
});

describe('spreadPoint · 同一条边上的多个连线要分散开', () => {
  it('只有一条连线时还是边中点，位置一点不变', () => {
    expect(spreadPoint(box(0, 0), 'bottom', 0, 1)).toEqual({ x: 50, y: 60 });
    expect(spreadPoint(box(0, 0), 'right', 0, 1)).toEqual({ x: 100, y: 30 });
  });

  it('三条竖着下来的连线，落在下边三个不同的点上', () => {
    const points = [0, 1, 2].map((i) => spreadPoint(box(0, 0), 'bottom', i, 3));
    expect(new Set(points.map((p) => p.x)).size).toBe(3);
    expect(points.every((p) => p.y === 60)).toBe(true);
    expect(points[0]!.x).toBeLessThan(points[1]!.x);
    expect(points[1]!.x).toBeLessThan(points[2]!.x);
  });

  it('分散范围比整条边窄 —— 贴到角上比挤在中间更难看', () => {
    const points = [0, 1, 2].map((i) => spreadPoint(box(0, 0, 100, 60), 'bottom', i, 3));
    expect(points[0]!.x).toBeGreaterThan(0);
    expect(points[2]!.x).toBeLessThan(100);
    // 三条线落在 -1/4、0、+1/4 的位置上，两端相距 width × ratio × (count-1)/(count+1)
    expect(points[2]!.x - points[0]!.x).toBeCloseTo(100 * SPREAD_RATIO * (2 / 4), 6);
  });

  it('横向的边按 y 分散，左边缘按 y 分散', () => {
    expect(new Set([0, 1, 2].map((i) => spreadPoint(box(0, 0), 'left', i, 3).y)).size).toBe(3);
    expect(new Set([0, 1, 2].map((i) => spreadPoint(box(0, 0), 'top', i, 3).x)).size).toBe(3);
  });

  it('给个离谱的序号也不算出边框的坐标', () => {
    const p = spreadPoint(box(0, 0), 'bottom', 99, 3);
    expect(Number.isFinite(p.x)).toBe(true);
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x).toBeLessThanOrEqual(100);
  });
});

describe('assignEndpoints · 每条连线该从哪一点出发', () => {
  const parent = { id: 'p', x: 100, y: 0, width: 100, height: 60 };
  const a = { id: 'a', x: 0, y: 200, width: 80, height: 40 };
  const b = { id: 'b', x: 110, y: 200, width: 80, height: 40 };
  const c = { id: 'c', x: 220, y: 200, width: 80, height: 40 };
  const lookup = (id: string) => [parent, a, b, c].find((el) => el.id === id) as never;

  it('一个父节点连三个孩子：三条从父节点下边出来，落点各不相同', () => {
    const links = [
      connector('c1', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'a' }),
      connector('c2', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'b' }),
      connector('c3', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'c' }),
    ];
    const ends = assignEndpoints(links, lookup);
    const starts = ['c1', 'c2', 'c3'].map((id) => ends.get(id)!.start);
    expect(new Set(starts.map((p) => p.x)).size).toBe(3);
    expect(starts.every((p) => p.y === 60)).toBe(true);
  });

  it('分散顺序按孩子的 x 排 —— 左边的孩子接左边的线，别交叉', () => {
    const links = [
      connector('c3', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'c' }),
      connector('c1', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'a' }),
      connector('c2', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'b' }),
    ];
    const ends = assignEndpoints(links, lookup);
    expect(ends.get('c1')!.start.x).toBeLessThan(ends.get('c2')!.start.x);
    expect(ends.get('c2')!.start.x).toBeLessThan(ends.get('c3')!.start.x);
  });

  it('只有一条线时端点就是边中点', () => {
    const links = [connector('c1', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'b' })];
    const ends = assignEndpoints(links, lookup);
    expect(ends.get('c1')!.start).toEqual({ x: 150, y: 60 });
  });

  it('锚点默认让位给几何：孩子都在下面，写死 right 也从下边出', () => {
    // 框挪到别的方向之后，写死的边已经背对着孩子了 —— 照着它画，线会先从
    // 右边横着甩出去再拐回来，箭头方向看着就是错的（用户报的就是这个）。
    const links = [
      connector('c1', { kind: 'element', elementId: 'p', anchor: 'right' }, { kind: 'element', elementId: 'b' }),
      connector('c2', { kind: 'element', elementId: 'p', anchor: 'right' }, { kind: 'element', elementId: 'c' }),
    ];
    const ends = assignEndpoints(links, lookup);
    expect(ends.get('c1')!.fromSide).toBe('bottom');
    expect(ends.get('c1')!.start.y).toBe(60);
  });

  it('人手拖过的线（style.manualRoute）写着哪条边就从哪条边出', () => {
    // 拖动连线是明确的选择：盒子再挪，这条线也留在人选的那条边上。
    const links = [
      { ...connector('c1', { kind: 'element', elementId: 'p', anchor: 'right' }, { kind: 'element', elementId: 'b' }), style: { manualRoute: true } },
      { ...connector('c2', { kind: 'element', elementId: 'p', anchor: 'right' }, { kind: 'element', elementId: 'c' }), style: { manualRoute: true } },
    ];
    const ends = assignEndpoints(links, lookup);
    expect(ends.get('c1')!.fromSide).toBe('right');
    expect(ends.get('c1')!.start.x).toBe(200);
    expect(ends.get('c1')!.start.y).not.toBe(ends.get('c2')!.start.y);
  });

  it('端点是被删掉的元素时不返回端点（交给渲染层的兜底）', () => {
    const links = [connector('c1', { kind: 'element', elementId: 'gone' }, { kind: 'element', elementId: 'b' })];
    expect(assignEndpoints(links, lookup).get('c1')).toBeUndefined();
  });

  it('把目标框拖到右边，两头都换边：右出、左进', () => {
    // 用户原话：「箭头指向的方框在那一侧，箭头就指向哪一侧，线段出去的地方也要跟着改」。
    const moved = { id: 'b', x: 400, y: 0, width: 80, height: 40 };
    const lookupMoved = (id: string) => [parent, a, moved, c].find((el) => el.id === id) as never;
    const links = [connector('c1', { kind: 'element', elementId: 'p' }, { kind: 'element', elementId: 'b' })];
    const ends = assignEndpoints(links, lookupMoved).get('c1')!;
    expect(ends.fromSide).toBe('right');
    expect(ends.toSide).toBe('left');
    expect(ends.start).toEqual({ x: 200, y: 30 });
    expect(ends.end).toEqual({ x: 400, y: 20 });
  });
});