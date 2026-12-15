import { describe, expect, it } from 'vitest';

import {
  ALIGN_BUTTONS,
  BORDER_WIDTH_OPTIONS,
  CORNER_RADII,
  FILL_SWATCHES,
  OPACITY_PRESETS,
  STROKE_STYLES,
  STROKE_SWATCHES,
  STROKE_WIDTHS,
  STYLE_PRESETS,
  nextStrokeWidth,
  presetById,
  presetsFor,
  presetsForAll,
} from './style-presets';

describe('STYLE_PRESETS · 预设都长得对', () => {
  it('id 不重复', () => {
    const ids = STYLE_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('每个预设都有名字、提示和非空样式', () => {
    for (const preset of STYLE_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.hint.length).toBeGreaterThan(4);
      expect(Object.keys(preset.style).length).toBeGreaterThan(0);
    }
  });

  it('每个预设至少能用在一类元素上，而且只用它认识的类型', () => {
    for (const preset of STYLE_PRESETS) {
      expect(preset.kinds.length).toBeGreaterThan(0);
      for (const kind of preset.kinds) {
        expect(['text', 'shape', 'note', 'connector']).toContain(kind);
      }
    }
  });

  it('预设里只写 ElementStyle 认识的字段 —— 写错名字会被静默丢掉', () => {
    const allowed = new Set([
      'fill',
      'stroke',
      'strokeWidth',
      'opacity',
      'color',
      'fontSize',
      'fontWeight',
      'textAlign',
      'cornerRadius',
      'strokeStyle',
      'arrowStart',
      'arrowEnd',
    ]);
    for (const preset of STYLE_PRESETS) {
      for (const key of Object.keys(preset.style)) {
        expect(allowed.has(key)).toBe(true);
      }
    }
  });

  it('大标题比小标题大，小标题比正文大 —— 层级不能乱', () => {
    const title = presetById('title')?.style.fontSize ?? 0;
    const heading = presetById('heading')?.style.fontSize ?? 0;
    const body = presetById('body')?.style.fontSize ?? 0;
    expect(title).toBeGreaterThan(heading);
    expect(heading).toBeGreaterThan(body);
  });

  it('面板和卡片的底色不一样 —— 套错了就分不出层和卡片', () => {
    expect(presetById('panel')?.style.fill).not.toBe(presetById('card')?.style.fill);
  });
});

describe('presetById', () => {
  it('认识的 id 拿得到', () => {
    expect(presetById('panel')?.label).toBe('面板');
  });
});

describe('presetsFor · 单选时列哪些', () => {
  it('图形能套面板、卡片和各种字号', () => {
    const labels = presetsFor('shape').map((preset) => preset.id);
    expect(labels).toContain('panel');
    expect(labels).toContain('card');
    expect(labels).toContain('title');
  });

  it('纯文本没有填充和描边，所以不列面板和卡片', () => {
    const labels = presetsFor('text').map((preset) => preset.id);
    expect(labels).not.toContain('panel');
    expect(labels).not.toContain('card');
    expect(labels).toContain('title');
  });

  it('连线只有「粗箭头」这一档', () => {
    expect(presetsFor('connector').map((preset) => preset.id)).toEqual(['arrow-strong']);
  });

  it('便签能套卡片（便签本身就是一张纸）', () => {
    expect(presetsFor('note').map((preset) => preset.id)).toContain('card');
  });
});

describe('presetsForAll · 多选时列哪些', () => {
  it('只列出所有元素都支持的', () => {
    const labels = presetsForAll(['shape', 'text']).map((preset) => preset.id);
    expect(labels).not.toContain('panel');
    expect(labels).toContain('title');
  });

  it('图形和连线一起选，一个也没有', () => {
    expect(presetsForAll(['shape', 'connector'])).toEqual([]);
  });

  it('什么都没选就什么都不列', () => {
    expect(presetsForAll([])).toEqual([]);
  });

  it('同一个类型选几个也一样', () => {
    expect(presetsForAll(['note', 'note']).length).toBe(presetsFor('note').length);
  });
});

describe('细节常量', () => {
  it('填充色第一档是透明，值是 null', () => {
    expect(FILL_SWATCHES[0]).toEqual({ label: '透明', value: null });
  });

  it('对齐三档齐全', () => {
    expect(ALIGN_BUTTONS.map((item) => item.value)).toEqual(['left', 'center', 'right']);
  });

  it('线宽三档是 1 / 2 / 3', () => {
    expect(STROKE_WIDTHS).toEqual([1, 2, 3]);
  });

  it('线宽按一下往下一档，到头回到第一档', () => {
    expect(nextStrokeWidth(1)).toBe(2);
    expect(nextStrokeWidth(2)).toBe(3);
    expect(nextStrokeWidth(3)).toBe(1);
  });

  it('没设过线宽按 1 算，所以第一次按是 2', () => {
    expect(nextStrokeWidth(undefined)).toBe(2);
    expect(nextStrokeWidth(Number.NaN)).toBe(2);
  });

  it('填充、边框、线型、圆角、不透明度色盘齐全', () => {
    expect(FILL_SWATCHES.length).toBeGreaterThanOrEqual(16);
    expect(STROKE_SWATCHES.length).toBeGreaterThanOrEqual(12);
    expect(STROKE_STYLES.map((s) => s.value)).toEqual(['solid', 'dashed', 'dotted']);
    expect(BORDER_WIDTH_OPTIONS.length).toBeGreaterThanOrEqual(4);
    expect(CORNER_RADII.map((r) => r.value)).toContain(0);
    expect(OPACITY_PRESETS.map((o) => o.value)).toContain(1);
  });
});