import { describe, expect, it } from 'vitest';
import { MAX_TEXT_HEIGHT, fitTextBox } from './text-fit';
import type { Bounds } from '../types/canvas';

const box: Bounds = { x: 80, y: 40, width: 320, height: 40 };

describe('fitTextBox · 文字装不下就把框放高', () => {
  it('装得下就一个字都不动', () => {
    expect(fitTextBox(box, 30)).toEqual(box);
  });

  it('刚好装得下也不动 —— 边界上不动比乱动好', () => {
    expect(fitTextBox(box, 40)).toEqual(box);
  });

  it('装不下就长到需要的高度', () => {
    expect(fitTextBox(box, 96)).toEqual({ ...box, height: 96 });
  });

  it('只长不缩 —— 用户手动调高过的框不该自己弹回去', () => {
    const tall: Bounds = { ...box, height: 200 };
    expect(fitTextBox(tall, 30).height).toBe(200);
  });

  it('量出来的高度是小数时往上取整', () => {
    expect(fitTextBox(box, 96.2).height).toBe(97);
  });

  it('有上限 —— 一段疯长的文字不该把画布撑到几十万像素', () => {
    expect(fitTextBox(box, 999_999).height).toBe(MAX_TEXT_HEIGHT);
  });

  it('宽高以外的字段原样带着', () => {
    const out = fitTextBox(box, 96);
    expect(out.x).toBe(80);
    expect(out.y).toBe(40);
    expect(out.width).toBe(320);
  });

  it('不改传进来的那个盒子', () => {
    const original = { ...box };
    fitTextBox(box, 96);
    expect(box).toEqual(original);
  });
});
