import { describe, expect, it } from 'vitest';
import { ATTACH_TOLERANCE, edgeAttachment, followPoint, pointOnEdge } from './attach';

const box = (x: number, y: number, width = 100, height = 60) => ({ x, y, width, height });

describe('edgeAttachment · 这个点贴的是哪条边', () => {
  it('正好落在左边中点：左边，位置 0.5', () => {
    const at = edgeAttachment({ x: 0, y: 30 }, box(0, 0));
    expect(at).toMatchObject({ side: 'left', t: 0.5 });
    expect(at!.distance).toBe(0);
  });

  it('差几个像素也算贴着（手画的端点不会正好落在整数上）', () => {
    expect(edgeAttachment({ x: 103, y: 30 }, box(0, 0))?.side).toBe('right');
    expect(edgeAttachment({ x: 50, y: -4 }, box(0, 0))?.side).toBe('top');
    expect(edgeAttachment({ x: 52, y: 62 }, box(0, 0))?.side).toBe('bottom');
  });

  it('离得远就不是它的端点', () => {
    expect(edgeAttachment({ x: 50, y: 30 }, box(0, 0))).toBeNull();
    expect(edgeAttachment({ x: 0 + ATTACH_TOLERANCE + 1, y: 30 }, box(0, 0))).toBeNull();
  });

  it('在边的延长线上（框外面）不算 —— 否则会挂到不相干的框上', () => {
    // 点在框右下角外面，两边都超过了跨度
    expect(edgeAttachment({ x: 140, y: 100 }, box(0, 0))).toBeNull();
  });

  it('零尺寸的框也不算出 NaN', () => {
    const at = edgeAttachment({ x: 0, y: 0 }, box(0, 0, 0, 0));
    expect(at).not.toBeNull();
    expect(Number.isFinite(at!.t)).toBe(true);
  });
});

describe('pointOnEdge · 边上的点算回去', () => {
  it('四条边各自的中点', () => {
    expect(pointOnEdge('left', box(0, 0), 0.5)).toEqual({ x: 0, y: 30 });
    expect(pointOnEdge('right', box(0, 0), 0.5)).toEqual({ x: 100, y: 30 });
    expect(pointOnEdge('top', box(0, 0), 0.5)).toEqual({ x: 50, y: 0 });
    expect(pointOnEdge('bottom', box(0, 0), 0.5)).toEqual({ x: 50, y: 60 });
  });

  it('位置超出 0~1 也夹回去，不许跑到边外面', () => {
    expect(pointOnEdge('top', box(0, 0), 2)).toEqual({ x: 100, y: 0 });
    expect(pointOnEdge('top', box(0, 0), -1)).toEqual({ x: 0, y: 0 });
  });
});

describe('followPoint · 框挪了，贴在上面的点跟着走', () => {
  it('框往右挪 200，右边上的点也往右挪 200', () => {
    const moved = { ...box(200, 0), width: 100, height: 60 };
    expect(followPoint({ x: 100, y: 30 }, box(0, 0), moved)).toEqual({
      side: 'right',
      point: { x: 300, y: 30 },
    });
  });

  it('框变大了，贴在右边上的点跟着新的右边走（不是按中心位移）', () => {
    const moved = box(0, 0, 300, 60);
    expect(followPoint({ x: 100, y: 30 }, box(0, 0), moved)?.point).toEqual({ x: 300, y: 30 });
  });

  it('不贴在这个框上的点原样不动 —— 它属于别人', () => {
    expect(followPoint({ x: 500, y: 300 }, box(0, 0), box(200, 0))).toBeNull();
  });
});