import { describe, expect, it } from 'vitest';
import { LEFT_BUTTON, MIDDLE_BUTTON, RIGHT_BUTTON, canDrag, canMarquee, canResize, doubleClickEdits } from './interaction';

describe('右键不该拖动元素 · 只有左键算拖动', () => {
  it('左键能拖', () => {
    expect(canDrag(LEFT_BUTTON)).toBe(true);
  });

  it('右键按下不拖 —— 否则菜单还没弹出来元素已经挪进撤销栈了', () => {
    expect(canDrag(RIGHT_BUTTON)).toBe(false);
  });

  it('中键不拖：那是平移画布', () => {
    expect(canDrag(MIDDLE_BUTTON)).toBe(false);
  });

  it('未知按键也不拖（触控笔的橡皮键之类）', () => {
    expect(canDrag(5)).toBe(false);
  });
});

describe('改大小也只认左键', () => {
  it('左键可以', () => {
    expect(canResize(LEFT_BUTTON)).toBe(true);
  });

  it('右键 / 中键都不行', () => {
    expect(canResize(RIGHT_BUTTON)).toBe(false);
    expect(canResize(MIDDLE_BUTTON)).toBe(false);
  });
});

describe('双击进编辑只在选择模式', () => {
  it('选择模式下双击是编辑', () => {
    expect(doubleClickEdits('select')).toBe(true);
  });

  it('放置模式下双击是再放一个 —— 进去了画布会被编辑框吃掉', () => {
    expect(doubleClickEdits('rect')).toBe(false);
    expect(doubleClickEdits('text')).toBe(false);
    expect(doubleClickEdits('note')).toBe(false);
  });

  it('连线和平移模式下也不进编辑', () => {
    expect(doubleClickEdits('connect')).toBe(false);
    expect(doubleClickEdits('pan')).toBe(false);
  });
});

describe('框选只认左键', () => {
  it('左键起选框', () => {
    expect(canMarquee(LEFT_BUTTON)).toBe(true);
  });

  it('中键平移、右键菜单都不起选框', () => {
    expect(canMarquee(MIDDLE_BUTTON)).toBe(false);
    expect(canMarquee(RIGHT_BUTTON)).toBe(false);
  });
});