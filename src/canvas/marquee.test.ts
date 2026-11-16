import { describe, expect, it } from 'vitest';
import { elementsInRect, normalizeRect } from './marquee';
import type { ConnectorElement, ShapeElement, TextElement } from '../types/canvas';

function shape(id: string, x: number, y: number, width = 100, height = 60): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width,
    height,
    rotation: 0,
    text: id,
    z: 0,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  };
}

function text(id: string, x: number, y: number): TextElement {
  return { ...shape(id, x, y), type: 'text', text: id } as unknown as TextElement;
}

function connector(id: string, from: string, to: string): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: from, anchor: 'auto' },
    to: { kind: 'element', elementId: to, anchor: 'auto' },
    routing: 'straight',
    label: '',
    z: 0,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  };
}

describe('normalizeRect · 往哪边拖都算同一个框', () => {
  it('右下拖', () => {
    expect(normalizeRect({ x: 10, y: 20 }, { x: 110, y: 80 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 60,
    });
  });

  it('左上拖 —— 起点比终点大也得是个正常矩形', () => {
    expect(normalizeRect({ x: 110, y: 80 }, { x: 10, y: 20 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 60,
    });
  });

  it('斜着拖（左下 / 右上）也对', () => {
    expect(normalizeRect({ x: 110, y: 20 }, { x: 10, y: 80 })).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 60,
    });
  });

  it('没拖动时是个零面积的框，不是「整个画布」', () => {
    expect(normalizeRect({ x: 5, y: 5 }, { x: 5, y: 5 })).toEqual({
      x: 5,
      y: 5,
      width: 0,
      height: 0,
    });
  });
});

describe('elementsInRect · 框住谁', () => {
  const a = shape('a', 0, 0);
  const b = shape('b', 200, 200);
  const c = shape('c', 500, 500);
  const all = [a, b, c];

  it('完全在框里的被选中', () => {
    expect(elementsInRect(all, { x: -10, y: -10, width: 120, height: 80 })).toEqual(['a']);
  });

  it('只是擦到边也算 —— 框选是「碰到就选」，不是「全包住才选」', () => {
    // 框只压到 a 的右下角
    expect(elementsInRect(all, { x: 80, y: 40, width: 40, height: 40 })).toEqual(['a']);
  });

  it('挨着但没碰上就不算', () => {
    // a 是 x 0..100 / y 0..60，这个框从 x=100 起 —— 边界相接算相交，
    // 所以真正要测的是「再往右挪一点」
    expect(elementsInRect(all, { x: 101, y: 0, width: 50, height: 50 })).toEqual([]);
  });

  it('一个都没框住就是空数组，不是全部', () => {
    expect(elementsInRect(all, { x: 900, y: 900, width: 50, height: 50 })).toEqual([]);
  });

  it('零面积的框（点了一下没拖）什么都不选', () => {
    expect(elementsInRect(all, { x: 50, y: 30, width: 0, height: 0 })).toEqual([]);
  });

  it('空画布不炸', () => {
    expect(elementsInRect([], { x: 0, y: 0, width: 100, height: 100 })).toEqual([]);
  });

  it('保持元素原有顺序 —— 选中集合不该因为框选而乱序', () => {
    expect(elementsInRect(all, { x: -10, y: -10, width: 900, height: 900 })).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('文本也能被框住，不是只有图形', () => {
    const t = text('t', 0, 0);
    expect(elementsInRect([t], { x: -5, y: -5, width: 20, height: 20 })).toEqual(['t']);
  });

  it('连线的位置是算出来的：两端都被框住，它也在里面', () => {
    // a 在 (0,0)，b 在 (200,200)，连线从 a 中心连到 b 中心
    const line = connector('l', 'a', 'b');
    expect(elementsInRect([a, b, line], { x: -50, y: -50, width: 400, height: 400 })).toEqual([
      'a',
      'b',
      'l',
    ]);
  });

  it('只框住连线中间一段、两端都在外面 —— 连线不会被选中', () => {
    // 连线的 bounds 是从 a 中心到 b 中心的那条线段，框住的是空档偏上的位置
    const line = connector('l', 'a', 'b');
    expect(elementsInRect([a, b, line], { x: 120, y: -60, width: 20, height: 20 })).toEqual([]);
  });

  it('两端元素被删了的连线不会被算进来（它的 bounds 会塌成 0,0）', () => {
    const orphan = connector('orphan', 'gone-1', 'gone-2');
    expect(elementsInRect([orphan], { x: 100, y: 100, width: 20, height: 20 })).toEqual([]);
  });

  it('在原点框选，不会把「塌成 0,0」的孤儿连线捞出来', () => {
    // (0,0) 是合法坐标，所以不能靠坐标判断「这条线是不是孤儿」——
    // 得看它的两端还解析不解析得出来。否则用户会在左上角框到一个看不见的东西。
    const orphan = connector('orphan', 'gone-1', 'gone-2');
    expect(elementsInRect([orphan], { x: -10, y: -10, width: 30, height: 30 })).toEqual([]);
  });
});
