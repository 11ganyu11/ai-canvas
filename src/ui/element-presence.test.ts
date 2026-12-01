import { describe, expect, it } from 'vitest';
import { targetGone } from './element-presence';
import { acceptsResponse } from './interaction';

const exists = (id: string): boolean => id === 'a';

describe('targetGone · 手上的元素被删掉时要收手', () => {
  it('还在：什么都不用做', () => {
    expect(targetGone('a', exists)).toBe(false);
  });

  it('没了：要退出编辑态 / 取消改大小', () => {
    expect(targetGone('b', exists)).toBe(true);
  });

  it('本来就没在编辑：不算「没了」', () => {
    expect(targetGone(null, exists)).toBe(false);
    expect(targetGone(undefined, exists)).toBe(false);
  });
});

describe('acceptsResponse · 一轮还没跑完时别再开一轮', () => {
  it('空闲时接', () => {
    expect(acceptsResponse(false)).toBe(true);
  });

  it('忙的时候不接 —— 两个 pump 同时写 blocks，顺序会乱', () => {
    expect(acceptsResponse(true)).toBe(false);
  });
});
