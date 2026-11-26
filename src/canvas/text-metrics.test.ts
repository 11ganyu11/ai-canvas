import { describe, expect, it } from 'vitest';
import { MAX_AUTO_HEIGHT, TEXT_PADDING_X, charWidth, fitBoxToText, widestLine, wrapLines } from './text-metrics';

describe('charWidth · 汉字比西文宽', () => {
  it('一个汉字占满一个字号，西文约半个', () => {
    expect(charWidth('收', 16)).toBe(16);
    expect(charWidth('a', 16)).toBeCloseTo(8.8, 5);
  });
});

describe('wrapLines · 折行', () => {
  it('装得下就是一行', () => {
    expect(wrapLines('开始', 16, 200)).toBe(1);
  });

  it('宽度不够就折成多行', () => {
    expect(wrapLines('收集数据', 16, 40)).toBe(2);
  });

  it('显式换行按换行数的算', () => {
    expect(wrapLines('甲\n乙\n丙', 16, 200)).toBe(3);
  });

  it('空串算 0 行 —— 空框不该被撑高', () => {
    expect(wrapLines('', 16, 100)).toBe(0);
  });
});

describe('fitBoxToText · 只放大不缩小', () => {
  it('装得下就原样返回（连对象都不换）', () => {
    const box = { width: 160, height: 60 };
    expect(fitBoxToText(box, '开始')).toBe(box);
  });

  it('框太窄时把高度撐开，字不再被压成两半', () => {
    const fitted = fitBoxToText({ width: 60, height: 40 }, '收集数据', 16);
    expect(fitted.width).toBe(60);
    expect(fitted.height).toBeGreaterThan(40);
  });

  it('宽度连一个字都放不下时先撑宽度', () => {
    const fitted = fitBoxToText({ width: 20, height: 40 }, '收集', 16);
    expect(fitted.width).toBeGreaterThanOrEqual(16 + TEXT_PADDING_X * 2);
  });

  it('显式给的大框保持不动（那是排版意图）', () => {
    const fitted = fitBoxToText({ width: 400, height: 200 }, '短', 16);
    expect(fitted).toEqual({ width: 400, height: 200 });
  });

  it('空文字不撑高', () => {
    expect(fitBoxToText({ width: 80, height: 40 }, '   ')).toEqual({ width: 80, height: 40 });
  });

  it('超长文字有上限，不会撑出一张没有底的长条', () => {
    const long = '很长的一段文字'.repeat(200);
    expect(fitBoxToText({ width: 100, height: 40 }, long).height).toBeLessThanOrEqual(MAX_AUTO_HEIGHT);
  });

  it('字号更大需要更高的框', () => {
    const small = fitBoxToText({ width: 60, height: 40 }, '收集数据', 12);
    const big = fitBoxToText({ width: 60, height: 40 }, '收集数据', 28);
    expect(big.height).toBeGreaterThan(small.height);
  });
});

describe('widestLine', () => {
  it('取最长那一行的宽度', () => {
    expect(widestLine('开始\n很长的一行', 16)).toBe(16 * 5);
  });
});