import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOUBLE_CLICK_MS, createDeferredSelect } from './deferred-select';

describe('单击让位给双击 · 攒 220ms 再选', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('到点了才真选 —— 中间这一下就是留给双击的', () => {
    const picked: string[] = [];
    const deferred = createDeferredSelect((id) => picked.push(id));

    deferred.later('a');
    expect(picked).toEqual([]);
    expect(deferred.pending).toBe(true);

    vi.advanceTimersByTime(DOUBLE_CLICK_MS);
    expect(picked).toEqual(['a']);
    expect(deferred.pending).toBe(false);
  });

  it('双击先取消攒着的那次，改名时项目不会被切走', () => {
    const picked: string[] = [];
    const deferred = createDeferredSelect((id) => picked.push(id));

    deferred.later('a');
    deferred.cancel();
    vi.advanceTimersByTime(DOUBLE_CLICK_MS * 2);

    expect(picked).toEqual([]);
    expect(deferred.pending).toBe(false);
  });

  it('连点两个不同的项目，只有最后一个生效', () => {
    const picked: string[] = [];
    const deferred = createDeferredSelect((id) => picked.push(id));

    deferred.later('a');
    vi.advanceTimersByTime(100);
    deferred.later('b');
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);

    expect(picked).toEqual(['b']);
  });

  it('卸载之后不再触发 —— 否则会去调一个已经消失的组件的回调', () => {
    const picked: string[] = [];
    const deferred = createDeferredSelect((id) => picked.push(id));

    deferred.later('a');
    deferred.dispose();
    vi.advanceTimersByTime(DOUBLE_CLICK_MS * 2);

    expect(picked).toEqual([]);
    deferred.later('b');
    vi.advanceTimersByTime(DOUBLE_CLICK_MS * 2);
    expect(picked).toEqual([]);
  });

  it('取消之后再点还是能选', () => {
    const picked: string[] = [];
    const deferred = createDeferredSelect((id) => picked.push(id));

    deferred.later('a');
    deferred.cancel();
    deferred.later('b');
    vi.advanceTimersByTime(DOUBLE_CLICK_MS);

    expect(picked).toEqual(['b']);
  });
});