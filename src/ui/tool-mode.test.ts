import { afterEach, describe, expect, it, vi } from 'vitest';
import { ELEMENT_SIZE_DEFAULTS, SHAPE_KINDS } from '../types/canvas';
import { DEFAULT_TOOL_MODE, TOOL_LABELS, TOOL_MODES, TOOL_MODE_KEY, TOOL_SHORTCUTS, connectIntent, creationFor, describeToolMode, isToolMode, loadToolMode, modeForShortcut, normalizeToolMode, saveToolMode, specAt } from './tool-mode';

/** node 环境没有 localStorage，测存储相关的用例自己支一个。 */
function stubStorage(initial: Record<string, string> = {}, options: { throws?: boolean } = {}): void {
  const data = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      if (options.throws === true) throw new Error('boom');
      return data.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      if (options.throws === true) throw new Error('boom');
      data.set(key, value);
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('工具模式 · 清单', () => {
  it('模式清单 = 选择/平移/连线/文本/便签 + 全部图形种类，顺序固定', () => {
    // 顺序是有讲究的：两个「点元素」的鼠标模式在最前，然后是两种不成形的放置，
    // 最后按 SHAPE_KINDS 的顺序排图形 —— 契约里加一种形状，这里自动多一个。
    expect(TOOL_MODES).toEqual([
      'select',
      'pan',
      'connect',
      'text',
      'note',
      'rect',
      'rounded',
      'ellipse',
      'diamond',
      'triangle',
      'hexagon',
      'cylinder',
    ]);
  });

  it('每种图形都有对应的模式 —— 契约里加了形状，工具栏不该漏掉', () => {
    for (const shape of SHAPE_KINDS) {
      expect(TOOL_MODES).toContain(shape);
      expect(TOOL_LABELS[shape]).toBeTruthy();
    }
  });

  it('每个模式都有中文名和快捷键，快捷键不重复', () => {
    const keys = TOOL_MODES.map((mode) => TOOL_SHORTCUTS[mode]);
    for (const mode of TOOL_MODES) {
      expect(TOOL_LABELS[mode]).toBeTruthy();
      expect(keys.filter((key) => key === TOOL_SHORTCUTS[mode])).toHaveLength(1);
    }
  });
});

describe('工具模式 · 识别与回落', () => {
  it('认识的字符串就是它自己', () => {
    for (const mode of TOOL_MODES) expect(normalizeToolMode(mode)).toBe(mode);
  });

  it('不认识的（包括 null / 数字 / 对象）一律回落到选择', () => {
    for (const raw of [null, undefined, '', 'select2', 'SELECT', 7, {}, []]) {
      expect(normalizeToolMode(raw)).toBe(DEFAULT_TOOL_MODE);
    }
  });

  it('isToolMode 是窄化，不是取值', () => {
    expect(isToolMode('pan')).toBe(true);
    expect(isToolMode('pan2')).toBe(false);
    expect(isToolMode(null)).toBe(false);
  });
});

describe('工具模式 · 存取', () => {
  it('存过就读回来', () => {
    stubStorage({ [TOOL_MODE_KEY]: 'ellipse' });
    expect(loadToolMode()).toBe('ellipse');
  });

  it('没存过用默认值', () => {
    stubStorage();
    expect(loadToolMode()).toBe(DEFAULT_TOOL_MODE);
  });

  it('别人往这个 key 里写了垃圾，回落默认而不是崩掉', () => {
    stubStorage({ [TOOL_MODE_KEY]: '{"mode":"pen"}' });
    expect(loadToolMode()).toBe(DEFAULT_TOOL_MODE);
  });

  it('存储抛异常（隐私模式）也不炸', () => {
    stubStorage({}, { throws: true });
    expect(loadToolMode()).toBe(DEFAULT_TOOL_MODE);
    expect(() => saveToolMode('pan')).not.toThrow();
  });

  it('存下去的是原样的 mode 字符串', () => {
    stubStorage();
    saveToolMode('diamond');
    expect(localStorage.getItem(TOOL_MODE_KEY)).toBe('diamond');
  });
});

describe('工具模式 · 哪些模式会新建元素', () => {
  it('选择和平移不建东西', () => {
    expect(creationFor('select')).toBeNull();
    expect(creationFor('pan')).toBeNull();
  });

  it('文本和便签各有自己的类型和占位文字', () => {
    expect(creationFor('text')).toEqual({ type: 'text', text: '双击编辑文字' });
    expect(creationFor('note')).toEqual({ type: 'note', text: '双击编辑便签' });
  });

  it('三种形状都是 shape，带上各自的形状名', () => {
    expect(creationFor('rect')).toEqual({ type: 'shape', shape: 'rect', text: '形状' });
    expect(creationFor('ellipse')).toEqual({ type: 'shape', shape: 'ellipse', text: '形状' });
    expect(creationFor('diamond')).toEqual({ type: 'shape', shape: 'diamond', text: '形状' });
  });
});

describe('工具模式 · 点在哪里，东西就落在哪里', () => {
  it('落点说的是元素中心，不是左上角', () => {
    const spec = specAt('note', { x: 500, y: 400 });
    const size = ELEMENT_SIZE_DEFAULTS.note;
    expect(spec).toMatchObject({ type: 'note', x: 500 - size.width / 2, y: 400 - size.height / 2 });
  });

  it('每种能建东西的模式都给出对应的 type', () => {
    expect(specAt('text', { x: 0, y: 0 })?.type).toBe('text');
    expect(specAt('rect', { x: 0, y: 0 })).toMatchObject({ type: 'shape', shape: 'rect' });
    expect(specAt('diamond', { x: 0, y: 0 })).toMatchObject({ type: 'shape', shape: 'diamond' });
  });

  it('选择和平移模式下点画布不会建出东西来', () => {
    expect(specAt('select', { x: 10, y: 10 })).toBeNull();
    expect(specAt('pan', { x: 10, y: 10 })).toBeNull();
  });

  it('坐标取整 —— 否则画布上全是 137.4218753 这种数', () => {
    const spec = specAt('rect', { x: 100.6, y: 200.4 });
    expect(Number.isInteger(spec?.x)).toBe(true);
    expect(Number.isInteger(spec?.y)).toBe(true);
    expect(spec?.x).toBe(Math.round(100.6 - ELEMENT_SIZE_DEFAULTS.shape.width / 2));
  });
});

describe('工具模式 · 快捷键', () => {
  it('大小写都认', () => {
    expect(modeForShortcut('v')).toBe('select');
    expect(modeForShortcut('V')).toBe('select');
    expect(modeForShortcut('h')).toBe('pan');
    expect(modeForShortcut('R')).toBe('rect');
  });

  it('别的键返回 null，不是回落到选择', () => {
    // 回落会让「随便按个键」都跳回选择模式，正在放置形状的人会被弹出去。
    expect(modeForShortcut('q')).toBeNull();
    expect(modeForShortcut('Escape')).toBeNull();
    expect(modeForShortcut('')).toBeNull();
  });
});

describe('工具模式 · 给人看的提示', () => {
  it('选择模式说清楚拖动会发生什么', () => {
    expect(describeToolMode('select')).toMatch(/移动/);
    expect(describeToolMode('select')).toMatch(/框选/);
    // 按住 Shift 能加选 —— 不说的话没人会去试
    expect(describeToolMode('select')).toMatch(/Shift/);
  });

  it('平移模式明说不会选中东西', () => {
    expect(describeToolMode('pan')).toMatch(/不会选中|不选中/);
  });

  it('放置模式告诉你去哪里点、怎么取消', () => {
    const hint = describeToolMode('rect');
    expect(hint).toContain('矩形');
    expect(hint).toMatch(/点一下/);
    expect(hint).toMatch(/Esc/);
  });
});

describe('工具模式 · 连线两下点完', () => {
  it('还没选起点时，第一下就是选起点', () => {
    expect(connectIntent(null, 's1')).toEqual({ kind: 'start', from: 's1' });
  });

  it('已经有起点了，点另一个元素就是连线', () => {
    expect(connectIntent('s1', 's2')).toEqual({ kind: 'connect', from: 's1', to: 's2' });
  });

  it('再点一次起点本身 = 改主意了，取消，不要自作主张连成自己连自己', () => {
    expect(connectIntent('s1', 's1')).toEqual({ kind: 'cancel' });
  });

  it('方向是有意义的：反过来是另一条线，不能被去重掉', () => {
    expect(connectIntent('s1', 's2')).not.toEqual(connectIntent('s2', 's1'));
  });
});

describe('工具模式 · 连线模式', () => {
  it('它在清单里，有自己的标签和快捷键', () => {
    expect(TOOL_MODES).toContain('connect');
    expect(TOOL_LABELS.connect).toBe('连线');
    expect(TOOL_SHORTCUTS.connect).toBe('c');
  });

  it('连线不是放置模式：它自己不长元素，长的是元素之间的那条线', () => {
    expect(creationFor('connect')).toBeNull();
    expect(specAt('connect', { x: 100, y: 100 })).toBeNull();
  });

  it('按 c 切到连线', () => {
    expect(modeForShortcut('c')).toBe('connect');
  });

  it('提示要分两步说：还没选起点时告诉你怎么起头', () => {
    const hint = describeToolMode('connect');
    expect(hint).toMatch(/起点|先点/);
    expect(hint).toMatch(/Esc/);
  });

  it('选好起点之后提示跟着变，否则用户不知道下一步该干嘛', () => {
    const hint = describeToolMode('connect', true);
    expect(hint).toMatch(/再点|另一个/);
    expect(hint).toMatch(/Esc/);
  });

  it('存下来的连线模式读得回来', () => {
    stubStorage({ [TOOL_MODE_KEY]: 'connect' });
    expect(loadToolMode()).toBe('connect');
  });
});
