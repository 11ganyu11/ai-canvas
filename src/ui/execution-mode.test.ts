import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_EXECUTION_MODE,
  EXECUTION_MODE_KEY,
  describeExecutionMode,
  loadExecutionMode,
  normalizeExecutionMode,
  saveExecutionMode,
} from './execution-mode';

/** node 环境里没有 localStorage，装一个假的。 */
function stubStorage(initial: Record<string, string> = {}, options: { throws?: boolean } = {}): Map<string, string> {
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

describe('normalizeExecutionMode', () => {
  it('没存过（null）时给默认值', () => {
    expect(normalizeExecutionMode(null)).toBe(DEFAULT_EXECUTION_MODE);
  });

  it('默认是自动执行（先能用起来）', () => {
    expect(DEFAULT_EXECUTION_MODE).toBe('auto_with_rollback');
  });

  it('认识的两个值原样返回', () => {
    expect(normalizeExecutionMode('auto_with_rollback')).toBe('auto_with_rollback');
    expect(normalizeExecutionMode('plan_then_execute')).toBe('plan_then_execute');
  });

  it('不认识的值回落到默认，而不是把它当成合法模式', () => {
    // 不认识的值要是漏过去了，needsApproval 会拿它跟 'plan_then_execute' 比，
    // 结果是「悄悄变成自动执行」—— 用户以为自己开了审批。
    expect(normalizeExecutionMode('plan')).toBe(DEFAULT_EXECUTION_MODE);
    expect(normalizeExecutionMode('PLAN_THEN_EXECUTE')).toBe(DEFAULT_EXECUTION_MODE);
    expect(normalizeExecutionMode('')).toBe(DEFAULT_EXECUTION_MODE);
    expect(normalizeExecutionMode(42)).toBe(DEFAULT_EXECUTION_MODE);
    expect(normalizeExecutionMode({ mode: 'plan_then_execute' })).toBe(DEFAULT_EXECUTION_MODE);
    expect(normalizeExecutionMode(undefined)).toBe(DEFAULT_EXECUTION_MODE);
  });
});

describe('describeExecutionMode', () => {
  it('两种模式都有中文说明，且不一样', () => {
    const auto = describeExecutionMode('auto_with_rollback');
    const plan = describeExecutionMode('plan_then_execute');

    expect(auto).not.toBe('');
    expect(plan).not.toBe('');
    expect(auto).not.toBe(plan);
  });

  it('先确认那条要说明白「会停下来问」', () => {
    expect(describeExecutionMode('plan_then_execute')).toMatch(/确认|问|点头/u);
  });
});

describe('读写 localStorage', () => {
  it('没存过时读回默认值', () => {
    stubStorage();

    expect(loadExecutionMode()).toBe(DEFAULT_EXECUTION_MODE);
  });

  it('存进去再读出来是同一个', () => {
    stubStorage();

    saveExecutionMode('plan_then_execute');

    expect(loadExecutionMode()).toBe('plan_then_execute');
  });

  it('存在固定的 key 上', () => {
    const data = stubStorage();

    saveExecutionMode('plan_then_execute');

    expect(data.get(EXECUTION_MODE_KEY)).toBe('plan_then_execute');
  });

  it('别人往这个 key 里写了垃圾，读的时候回落到默认', () => {
    stubStorage({ [EXECUTION_MODE_KEY]: '随便什么东西' });

    expect(loadExecutionMode()).toBe(DEFAULT_EXECUTION_MODE);
  });

  it('存储读不出来（隐私模式）时不炸，用默认值', () => {
    stubStorage({}, { throws: true });

    expect(loadExecutionMode()).toBe(DEFAULT_EXECUTION_MODE);
  });

  it('存储写不进去时也不炸 —— 这次会话里仍然是生效的', () => {
    stubStorage({}, { throws: true });

    expect(() => saveExecutionMode('plan_then_execute')).not.toThrow();
  });
});
