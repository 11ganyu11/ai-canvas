import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_STEP_LIMIT,
  STEP_LIMIT_CHOICES,
  describeStepLimit,
  loadStepLimit,
  normalizeStepLimit,
  saveStepLimit,
} from './step-limit';
import { MAX_TOOL_STEPS, MIN_TOOL_STEPS } from '../agent/session';

/** node 环境里没有 localStorage，装一个假的。 */
function stubStorage(
  initial: Record<string, string> = {},
  options: { throws?: boolean } = {},
): Map<string, string> {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      if (options.throws === true) throw new Error('存储被禁用');
      return data.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (options.throws === true) throw new Error('配额满了');
      data.set(key, value);
    },
  });
  return data;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/* ====================================================== 步数上限设置 ==== */

describe('步数上限设置', () => {
  it('默认是 30 步 —— 够画一张流程图', () => {
    expect(DEFAULT_STEP_LIMIT).toBe(30);
  });

  it('没存过用默认', () => {
    stubStorage();
    expect(loadStepLimit()).toBe(DEFAULT_STEP_LIMIT);
  });

  it('存过就读回来', () => {
    stubStorage({ 'ai-canvas.steps.v1': '60' });
    expect(loadStepLimit()).toBe(60);
  });

  it('垃圾值一律回落默认', () => {
    for (const raw of ['', 'abc', 'NaN', '{}', 'null', '0', '-3', 'Infinity']) {
      expect(normalizeStepLimit(raw)).toBe(DEFAULT_STEP_LIMIT);
    }
    expect(normalizeStepLimit(undefined)).toBe(DEFAULT_STEP_LIMIT);
    expect(normalizeStepLimit(null)).toBe(DEFAULT_STEP_LIMIT);
  });

  it('不是整数的向下取整，超范围的夹到边界', () => {
    expect(normalizeStepLimit(12.7)).toBe(12);
    expect(normalizeStepLimit(100000)).toBe(MAX_TOOL_STEPS);
    expect(normalizeStepLimit(1)).toBe(1);
  });

  it('可选档位都在合法范围内', () => {
    for (const n of STEP_LIMIT_CHOICES) {
      expect(n).toBeGreaterThanOrEqual(MIN_TOOL_STEPS);
      expect(n).toBeLessThanOrEqual(MAX_TOOL_STEPS);
    }
  });

  it('存不进去也不炸', () => {
    stubStorage({}, { throws: true });
    expect(() => saveStepLimit(60)).not.toThrow();
    expect(loadStepLimit()).toBe(DEFAULT_STEP_LIMIT);
  });

  it('会描述成人话', () => {
    expect(describeStepLimit(30)).toContain('30');
  });
});
