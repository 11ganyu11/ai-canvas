import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FONT_SIZE,
  FONT_PRESETS,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  TEXT_COLORS,
  clampFontSize,
  stepFontSize,
  styleUpdates,
  supportsTextStyle,
  textStyleOf,
} from './text-style';
import type { ConnectorElement, NoteElement, ShapeElement, TextElement } from '../types/canvas';

const META = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function text(over: Partial<TextElement> = {}): TextElement {
  return { id: 't1', type: 'text', x: 0, y: 0, width: 200, height: 40, rotation: 0, z: 0, text: '你好', style: {}, meta: META, ...over };
}

function shape(over: Partial<ShapeElement> = {}): ShapeElement {
  return { id: 's1', type: 'shape', shape: 'rect', x: 0, y: 0, width: 160, height: 60, rotation: 0, z: 0, text: '开始', style: {}, meta: META, ...over };
}

function note(over: Partial<NoteElement> = {}): NoteElement {
  return { id: 'n1', type: 'note', x: 0, y: 0, width: 180, height: 140, rotation: 0, z: 0, text: '便签', style: {}, meta: META, ...over };
}

function connector(): ConnectorElement {
  return {
    id: 'c1',
    type: 'connector',
    z: 1,
    label: '是',
    routing: 'orthogonal',
    from: { kind: 'point', x: 0, y: 0 },
    to: { kind: 'point', x: 10, y: 10 },
    style: {},
    meta: META,
  };
}

describe('clampFontSize · 字号得在能用的范围里', () => {
  it('正常值原样返回并取整', () => {
    expect(clampFontSize(18)).toBe(18);
    expect(clampFontSize(18.6)).toBe(19);
  });

  it('太小的抬到下限，太大的压到上限 —— 0 号字等于字消失了', () => {
    expect(clampFontSize(1)).toBe(MIN_FONT_SIZE);
    expect(clampFontSize(500)).toBe(MAX_FONT_SIZE);
    expect(clampFontSize(-8)).toBe(MIN_FONT_SIZE);
  });

  it('坏值（undefined / NaN / Infinity）回落默认字号，而不是变成 0', () => {
    expect(clampFontSize(undefined)).toBe(DEFAULT_FONT_SIZE);
    expect(clampFontSize(Number.NaN)).toBe(DEFAULT_FONT_SIZE);
    expect(clampFontSize(Number.POSITIVE_INFINITY)).toBe(DEFAULT_FONT_SIZE);
  });
});

describe('stepFontSize · 按一下加减', () => {
  it('每次走一个 FONT_STEP', () => {
    expect(stepFontSize(16, 1)).toBe(18);
    expect(stepFontSize(16, -1)).toBe(14);
  });

  it('没设过字号时从默认值起步', () => {
    expect(stepFontSize(undefined, 1)).toBe(DEFAULT_FONT_SIZE + 2);
  });

  it('到头就停住，不会绕回另一端', () => {
    expect(stepFontSize(MAX_FONT_SIZE, 1)).toBe(MAX_FONT_SIZE);
    expect(stepFontSize(MIN_FONT_SIZE, -1)).toBe(MIN_FONT_SIZE);
  });
});

describe('supportsTextStyle · 谁能调字', () => {
  it('文本、便签、图形都有可调的文字', () => {
    expect(supportsTextStyle(text())).toBe(true);
    expect(supportsTextStyle(note())).toBe(true);
    expect(supportsTextStyle(shape())).toBe(true);
  });

  it('连线不算 —— 它的字是贴着线画的，字号由线决定', () => {
    expect(supportsTextStyle(connector())).toBe(false);
  });
});

describe('textStyleOf · 读到四个确定的值', () => {
  it('什么都没设时给一套默认：黑字 16 号、居中、不加粗', () => {
    expect(textStyleOf(undefined)).toEqual({
      color: TEXT_COLORS[0],
      fontSize: DEFAULT_FONT_SIZE,
      fontWeight: 'normal',
      textAlign: 'center',
    });
  });

  it('设了的照读，残缺的用默认补齐', () => {
    const values = textStyleOf({ color: '#dc2626', fontSize: 24, fontWeight: 'bold' });
    expect(values.color).toBe('#dc2626');
    expect(values.fontSize).toBe(24);
    expect(values.fontWeight).toBe('bold');
    expect(values.textAlign).toBe('center');
  });

  it('存进去的字号坏了也照读不误（拿默认值顶上）', () => {
    expect(textStyleOf({ fontSize: Number.NaN }).fontSize).toBe(DEFAULT_FONT_SIZE);
  });
});

describe('styleUpdates · 一次改一批', () => {
  it('每个元素一条 patch，都带同一套样式', () => {
    const specs = styleUpdates([text(), note()], { fontSize: 24 });
    expect(specs).toEqual([
      { id: 't1', patch: { style: { fontSize: 24 } } },
      { id: 'n1', patch: { style: { fontSize: 24 } } },
    ]);
  });

  it('**合并**而不是替换：改字号不能把原来的颜色和粗体抹掉', () => {
    const specs = styleUpdates([text({ style: { color: '#dc2626', fontWeight: 'bold' } })], {
      fontSize: 28,
    });
    expect(specs[0]!.patch.style).toEqual({
      color: '#dc2626',
      fontWeight: 'bold',
      fontSize: 28,
    });
  });

  it('空选中就是空数组，不写空 patch', () => {
    expect(styleUpdates([], { fontSize: 24 })).toEqual([]);
  });
});

describe('常量', () => {
  it('预设字号都在合法区间里，且从小到大', () => {
    expect(FONT_PRESETS.every((size) => size >= MIN_FONT_SIZE && size <= MAX_FONT_SIZE)).toBe(true);
    expect([...FONT_PRESETS].sort((a, b) => a - b)).toEqual([...FONT_PRESETS]);
  });

  it('调色板里没有重复色', () => {
    expect(new Set(TEXT_COLORS).size).toBe(TEXT_COLORS.length);
  });
});