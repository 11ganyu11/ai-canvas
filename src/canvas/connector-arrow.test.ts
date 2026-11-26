import { describe, expect, it } from 'vitest';
import {
  ARROW_MODES,
  DEFAULT_ARROW_MODE,
  arrowModeOf,
  arrowStyleOf,
  describeArrowMode,
  isArrowMode,
  nextArrowMode,
  normalizeArrowMode,
} from './connector-arrow';

describe('normalizeArrowMode · 认不出来时的兜底', () => {
  it('三种都认', () => {
    expect(normalizeArrowMode('end')).toBe('end');
    expect(normalizeArrowMode('both')).toBe('both');
    expect(normalizeArrowMode('none')).toBe('none');
  });

  it('坏值一律按单箭头 —— 少了箭头，流程图就读不通了', () => {
    expect(normalizeArrowMode('arrow')).toBe('end');
    expect(normalizeArrowMode(undefined)).toBe('end');
    expect(normalizeArrowMode(1)).toBe('end');
    expect(DEFAULT_ARROW_MODE).toBe('end');
  });
});

describe('arrowModeOf · 从样式读回来', () => {
  it('什么都没设就是单箭头（老画布全是箭头，行为不变）', () => {
    expect(arrowModeOf(undefined)).toBe('end');
    expect(arrowModeOf({})).toBe('end');
  });

  it('arrowEnd: false 就是没有箭头', () => {
    expect(arrowModeOf({ arrowEnd: false })).toBe('none');
  });

  it('两头都有是 both', () => {
    expect(arrowModeOf({ arrowEnd: true, arrowStart: true })).toBe('both');
  });

  it('round-trip：写进去再读回来还是同一个模式', () => {
    for (const mode of ARROW_MODES) {
      expect(arrowModeOf(arrowStyleOf(mode))).toBe(mode);
    }
  });
});

describe('arrowStyleOf · 切模式不会留下半个箭头', () => {
  it('无箭头时两个字段都要写 false', () => {
    expect(arrowStyleOf('none')).toEqual({ arrowEnd: false, arrowStart: false });
  });

  it('从双箭头切到无箭头，起点那只箭头必须被清掉', () => {
    const from = { ...arrowStyleOf('both') };
    const to = { ...from, ...arrowStyleOf('none') };
    expect(arrowModeOf(to)).toBe('none');
  });

  it('单箭头要明确关掉起点箭头', () => {
    expect(arrowStyleOf('end')).toEqual({ arrowEnd: true, arrowStart: false });
  });
});

describe('轮换与文案', () => {
  it('点一下按 单箭头 → 双箭头 → 无箭头 循环', () => {
    expect(nextArrowMode('end')).toBe('both');
    expect(nextArrowMode('both')).toBe('none');
    expect(nextArrowMode('none')).toBe('end');
  });

  it('每种模式都有说得清的人话，且互不重复', () => {
    const labels = ARROW_MODES.map(describeArrowMode);
    expect(new Set(labels).size).toBe(labels.length);
    expect(describeArrowMode('none')).toMatch(/关联/);
    expect(describeArrowMode('end')).toMatch(/顺序/);
  });

  it('isArrowMode 只认这三种', () => {
    expect(isArrowMode('none')).toBe(true);
    expect(isArrowMode('none ')).toBe(false);
    expect(isArrowMode(null)).toBe(false);
  });
});