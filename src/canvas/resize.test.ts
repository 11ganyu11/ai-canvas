import { describe, expect, it } from 'vitest';
import { MIN_ELEMENT_SIZE, RESIZE_HANDLES, resizeBounds } from './resize';
import type { Bounds } from '../types/canvas';

const box: Bounds = { x: 100, y: 200, width: 160, height: 80 };

describe('resizeBounds · 拖哪个角长哪边', () => {
  it('拖右下角：左上角不动，右下角跟着走', () => {
    expect(resizeBounds(box, 'se', 40, 20)).toEqual({ x: 100, y: 200, width: 200, height: 100 });
  });

  it('拖左上角：右下角不动', () => {
    expect(resizeBounds(box, 'nw', -40, -20)).toEqual({ x: 60, y: 180, width: 200, height: 100 });
  });

  it('往反方向拖同一个角是缩小', () => {
    expect(resizeBounds(box, 'nw', 40, 20)).toEqual({ x: 140, y: 220, width: 120, height: 60 });
  });

  it('拖上边：只有高度变，x 和宽度不受影响', () => {
    expect(resizeBounds(box, 'n', 999, -30)).toEqual({ x: 100, y: 170, width: 160, height: 110 });
  });

  it('拖下边：上边不动', () => {
    expect(resizeBounds(box, 's', 999, 30)).toEqual({ x: 100, y: 200, width: 160, height: 110 });
  });

  it('拖右边：只有宽度变，y 和高度不受影响', () => {
    expect(resizeBounds(box, 'e', 50, 999)).toEqual({ x: 100, y: 200, width: 210, height: 80 });
  });

  it('拖左边：右边不动', () => {
    expect(resizeBounds(box, 'w', -50, 999)).toEqual({ x: 50, y: 200, width: 210, height: 80 });
  });

  it('八个把手都在，没有漏的', () => {
    expect([...RESIZE_HANDLES].sort()).toEqual(['e', 'n', 'ne', 'nw', 's', 'se', 'sw', 'w']);
    expect(RESIZE_HANDLES).toHaveLength(8);
  });
});

describe('resizeBounds · 缩到最小就停住，不许翻过来', () => {
  it('右下角往左上拖太多，宽度停在最小值', () => {
    const out = resizeBounds(box, 'se', -999, -999);
    expect(out.width).toBe(MIN_ELEMENT_SIZE);
    expect(out.height).toBe(MIN_ELEMENT_SIZE);
    // 左上角还是原来的位置
    expect(out.x).toBe(100);
    expect(out.y).toBe(200);
  });

  it('左上角往右下拖太多，右下角不动', () => {
    const out = resizeBounds(box, 'nw', 999, 999);
    expect(out.width).toBe(MIN_ELEMENT_SIZE);
    expect(out.height).toBe(MIN_ELEMENT_SIZE);
    // 右下角 = 260, 280，必须还在那儿
    expect(out.x + out.width).toBe(260);
    expect(out.y + out.height).toBe(280);
  });

  it('拖上边往下拖过头，下边不动', () => {
    const out = resizeBounds(box, 'n', 0, 999);
    expect(out.height).toBe(MIN_ELEMENT_SIZE);
    expect(out.y + out.height).toBe(280);
  });

  it('最小值可以调', () => {
    expect(resizeBounds(box, 'se', -999, -999, { minSize: 5 }).width).toBe(5);
  });
});

describe('resizeBounds · 按住 Shift 锁比例', () => {
  it('右下角：比例和原来一样', () => {
    const out = resizeBounds(box, 'se', 80, 0, { keepAspect: true });
    expect(out.width / out.height).toBeCloseTo(box.width / box.height, 5);
    expect(out.x).toBe(100);
    expect(out.y).toBe(200);
  });

  it('往大的那一维看齐 —— 拖得多的那个方向说了算', () => {
    // 横向拖 80，纵向拖 0：宽度确实该按横向走
    const wide = resizeBounds(box, 'se', 80, 0, { keepAspect: true });
    expect(wide.width).toBe(240);
    // 纵向拖 80，横向拖 0：高度说了算
    const tall = resizeBounds(box, 'se', 0, 80, { keepAspect: true });
    expect(tall.height).toBe(160);
  });

  it('只拖右边时高度跟着长，上边不动', () => {
    const out = resizeBounds(box, 'e', 80, 0, { keepAspect: true });
    expect(out.width / out.height).toBeCloseTo(2, 5);
    expect(out.y).toBe(200);
    expect(out.x).toBe(100);
  });

  it('锁比例也守最小值', () => {
    const out = resizeBounds(box, 'se', -999, -999, { keepAspect: true });
    expect(out.width).toBeGreaterThanOrEqual(MIN_ELEMENT_SIZE);
    expect(out.height).toBeGreaterThanOrEqual(MIN_ELEMENT_SIZE);
  });
});

describe('resizeBounds · 别的规矩', () => {
  it('结果是整数像素', () => {
    const out = resizeBounds(box, 'se', 13.7, 8.2);
    expect(Number.isInteger(out.x)).toBe(true);
    expect(Number.isInteger(out.y)).toBe(true);
    expect(Number.isInteger(out.width)).toBe(true);
    expect(Number.isInteger(out.height)).toBe(true);
    expect(out).toEqual({ x: 100, y: 200, width: 174, height: 88 });
  });

  it('一格没动就原样返回', () => {
    expect(resizeBounds(box, 'se', 0, 0)).toEqual(box);
  });

  it('不改传进来的那个盒子', () => {
    const original = { ...box };
    resizeBounds(box, 'se', 40, 20);
    expect(box).toEqual(original);
  });

  it('起点本身小于最小值时，也不会缩出负数', () => {
    const tiny: Bounds = { x: 0, y: 0, width: 4, height: 4 };
    const out = resizeBounds(tiny, 'se', 0, 0);
    expect(out.width).toBeGreaterThanOrEqual(MIN_ELEMENT_SIZE);
    expect(out.height).toBeGreaterThanOrEqual(MIN_ELEMENT_SIZE);
  });
});
