import { describe, expect, it } from 'vitest';
import { findFreeSpot } from './placement';
import { boundsIntersect, type Bounds, type CanvasElement } from '../types/canvas';

const CENTER = { x: 400, y: 300 };
const SHAPE = { width: 160, height: 60 };

const META = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function box(id: string, x: number, y: number, width = 160, height = 60): CanvasElement {
  return { id, type: 'shape', shape: 'rect', x, y, width, height, rotation: 0, text: id, z: 0, style: {}, meta: META };
}

function connector(id: string): CanvasElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'point', x: 0, y: 0 },
    to: { kind: 'point', x: 10, y: 10 },
    routing: 'straight',
    label: '',
    z: 0,
    style: {},
    meta: META,
  };
}

function boundsOf(el: CanvasElement): Bounds {
  if (el.type === 'connector') throw new Error('连线没有几何');
  return { x: el.x, y: el.y, width: el.width, height: el.height };
}

describe('findFreeSpot（新建元素该落在哪）', () => {
  it('空画布 → 正好落在中心，减掉自身一半宽高', () => {
    expect(findFreeSpot(SHAPE, CENTER, [])).toEqual({ x: 320, y: 270 });
  });

  it('中心被占 → 斜着让开，让到不压住为止', () => {
    // 不让开的话：连点三次工具栏「矩形/椭圆/菱形」，三个元素会精确重叠，
    // 用户只看得见最上面那个，会以为按钮坏了。
    // 注意是「一步 28px」而元素高 60px —— 所以要让三步才真正错开。
    expect(findFreeSpot(SHAPE, CENTER, [box('a', 320, 270)])).toEqual({ x: 404, y: 354 });
  });

  it('让开之后和占位的那个不再相交', () => {
    const taken = box('a', 320, 270);
    const spot = findFreeSpot(SHAPE, CENTER, [taken]);
    expect(boundsIntersect({ ...spot, ...SHAPE }, boundsOf(taken))).toBe(false);
  });

  it('连着两个占位 → 继续往右下让', () => {
    const elements = [box('a', 320, 270), box('b', 404, 354)];
    expect(findFreeSpot(SHAPE, CENTER, elements)).toEqual({ x: 488, y: 438 });
  });

  it('连点 4 次工具栏 → 4 个位置两两不相交', () => {
    const placed: CanvasElement[] = [];
    for (let i = 0; i < 4; i += 1) {
      const spot = findFreeSpot(SHAPE, CENTER, placed);
      placed.push(box(`e${i}`, spot.x, spot.y));
    }
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        expect(boundsIntersect(boundsOf(placed[i]!), boundsOf(placed[j]!))).toBe(false);
      }
    }
  });

  it('连线不占位（它的位置由两端算出来，不是一块地皮）', () => {
    expect(findFreeSpot(SHAPE, CENTER, [connector('c1'), connector('c2')])).toEqual({ x: 320, y: 270 });
  });

  it('文本也占位（它是画布上一样看得见的东西，压上去就是叠字）', () => {
    const text: CanvasElement = {
      id: 't1',
      type: 'text',
      x: 320,
      y: 270,
      width: 160,
      height: 60,
      rotation: 0,
      text: '标题',
      z: 0,
      style: {},
      meta: META,
    };
    expect(findFreeSpot(SHAPE, CENTER, [text])).toEqual({ x: 404, y: 354 });
  });

  it('远处有元素时照样用中心，不是每次都越让越远', () => {
    expect(findFreeSpot(SHAPE, CENTER, [box('far', 2000, 2000)])).toEqual({ x: 320, y: 270 });
  });

  it('让到头也给一个位置，不返回 undefined、不死循环', () => {
    const huge = box('huge', -10_000, -10_000, 20_000, 20_000);
    const spot = findFreeSpot(SHAPE, CENTER, [huge], 28, 3);
    expect(Number.isFinite(spot.x)).toBe(true);
    expect(Number.isFinite(spot.y)).toBe(true);
    expect(spot).toEqual({ x: 404, y: 354 });
  });

  it('返回整数像素（画布上不该出现 320.1 这种坐标）', () => {
    const spot = findFreeSpot({ width: 161, height: 61 }, { x: 400.6, y: 300.4 }, []);
    expect(spot).toEqual({ x: 320, y: 270 });
    expect(Number.isInteger(spot.x)).toBe(true);
    expect(Number.isInteger(spot.y)).toBe(true);
  });

  it('不修改传入的元素数组', () => {
    const elements = [box('a', 320, 270)];
    const before = structuredClone(elements);
    findFreeSpot(SHAPE, CENTER, elements);
    expect(elements).toEqual(before);
  });
});
