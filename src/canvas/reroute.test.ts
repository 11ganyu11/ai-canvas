import { describe, expect, it } from 'vitest';
import { facingOf, rerouteSides, sideToward } from './reroute';
import type { Bounds } from '../types/canvas';

const box = (x: number, y: number, width = 100, height = 60): Bounds => ({ x, y, width, height });

describe('sideToward · 鼠标甩到哪边，线就从哪边出去', () => {
  it('正右/正左/正上/正下各自给出那一条边', () => {
    const b = box(0, 0);
    expect(sideToward(b, { x: 500, y: 30 })).toBe('right');
    expect(sideToward(b, { x: -500, y: 30 })).toBe('left');
    expect(sideToward(b, { x: 50, y: -500 })).toBe('top');
    expect(sideToward(b, { x: 50, y: 500 })).toBe('bottom');
  });

  it('斜着甩的时候按「先撞到哪条边」算，不是按象限', () => {
    // 宽扁的框（100×60）：右上方甩出去、水平分量更大的话，横着能走 50、
    // 竖着只能走 30，先从**右边**出去。按象限算同样是「右」，但斜率一变
    // 象限判断就会给出错的边。
    expect(sideToward(box(0, 0), { x: 250, y: -70 })).toBe('right');
    // 同一个方向，换成瘦高的框（60×100）就先撞到上边。
    expect(sideToward(box(0, 0, 60, 100), { x: 120, y: -290 })).toBe('top');
  });

  it('鼠标掉在框里面时也给出「往外走」的那条边', () => {
    // 把线甩到左边的框上，意思就是「从它右边出来」——
    // 这里不该因为「点在框内」就没有答案。
    expect(sideToward(box(0, 0), { x: 90, y: 30 })).toBe('right');
    expect(sideToward(box(0, 0), { x: 10, y: 30 })).toBe('left');
  });

  it('点正好在中心时没有方向，返回 null 让调用方保留原来的边', () => {
    expect(sideToward(box(0, 0), { x: 50, y: 30 })).toBeNull();
  });

  it('零宽零高的框也给一条确定的边，不会算出 NaN', () => {
    const side = sideToward({ x: 0, y: 0, width: 0, height: 0 }, { x: 10, y: 0 });
    expect(side).toBe('right');
  });
});

describe('rerouteSides · 一次拖动同时算两头', () => {
  const a = box(0, 100);
  const b = box(200, 100);

  it('甩到两个框的上方：两头都改从上面走', () => {
    expect(rerouteSides(a, b, { x: 150, y: -120 }, { from: 'right', to: 'left' })).toEqual({
      from: 'top',
      to: 'top',
    });
  });

  it('甩到线的上方偏右：起点还是右边、终点改从上面进', () => {
    const sides = rerouteSides(a, b, { x: 320, y: -20 }, { from: 'bottom', to: 'left' });
    expect(sides.from).toBe('right');
    expect(sides.to).toBe('top');
  });

  it('某头没有方向时退回原来的边，只改另一头', () => {
    const sides = rerouteSides(a, b, { x: 50, y: 130 }, { from: 'left', to: 'right' });
    // 落点正好是 a 的中心 —— 这一头保持原样，另一头照算。
    expect(sides.from).toBe('left');
    expect(sides.to).toBe('left');
  });
});

describe('facingOf · 已经猜过一次的锚点收成确定的边', () => {
  it("'auto' 和 undefined 都退回下边", () => {
    expect(facingOf('auto')).toBe('bottom');
    expect(facingOf(undefined)).toBe('bottom');
  });

  it('四条边原样返回', () => {
    expect(facingOf('top')).toBe('top');
    expect(facingOf('right')).toBe('right');
    expect(facingOf('bottom')).toBe('bottom');
    expect(facingOf('left')).toBe('left');
  });
});