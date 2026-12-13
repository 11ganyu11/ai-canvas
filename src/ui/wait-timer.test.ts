import { describe, expect, it } from 'vitest';
import { elapsedLabel, formatElapsed } from './wait-timer';

describe('formatElapsed', () => {
  it('不足一分钟只显示秒', () => {
    expect(formatElapsed(0)).toBe('0s');
    expect(formatElapsed(999)).toBe('0s');
    expect(formatElapsed(12_000)).toBe('12s');
    expect(formatElapsed(59_900)).toBe('59s');
  });

  it('超过一分钟显示分与补零的秒', () => {
    expect(formatElapsed(60_000)).toBe('1m 00s');
    expect(formatElapsed(65_000)).toBe('1m 05s');
    expect(formatElapsed(3_600_000)).toBe('60m 00s');
  });

  it('负数当作 0（时钟回拨也不显示负数）', () => {
    expect(formatElapsed(-5_000)).toBe('0s');
  });
});

describe('elapsedLabel', () => {
  it('拼成一句读数', () => {
    expect(elapsedLabel(12_000)).toBe('已等待 12s');
  });
});
