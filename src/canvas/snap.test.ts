/* ============================================================================
 * 对齐吸附 —— 拖元素时，「差一点点对齐」自动变成「真的对齐」
 * ============================================================================
 * 为什么要有：analysis.ts 的 nearly_aligned 只能**发现**差一点对齐，
 * 用户想改还是得自己把坐标一个像素一个像素对。吸附是「预防」。
 *
 * 口径（全部是纯函数，输入世界坐标、输出偏移量）：
 *   - 参考线取每个元素的左 / 水平中心 / 右，上 / 垂直中心 / 下，共六条。
 *   - 移动中的元素也拿自己这六条去比，取**差值最小且不超过阈值**的那一条。
 *   - 只对齐、不强制：没有够近的参考线就原样返回 0 偏移。
 *   - 完全相等（差值 0）也算吸附，但不产生偏移 —— 用户已经对齐了，别推他。
 * ========================================================================== */
import { describe, expect, it } from 'vitest';
import type { Bounds } from '../types/canvas';
import { SNAP_THRESHOLD, snapBounds, snapResize } from './snap';

function box(x: number, y: number, width = 160, height = 60): Bounds {
  return { x, y, width, height };
}

describe('snapBounds · 差一点点就对齐', () => {
  it('左边差 3 像素 → 吸过去', () => {
    const result = snapBounds(box(103, 300), [box(100, 0)]);
    expect(result.dx).toBe(-3);
  });

  it('差得远就不动 —— 吸附不是「总是对齐」', () => {
    const result = snapBounds(box(120, 400), [box(100, 0)]);
    expect(result.dx).toBe(0);
    expect(result.guides).toEqual([]);
  });

  it('刚好等于阈值也会吸', () => {
    const result = snapBounds(box(100 + SNAP_THRESHOLD, 400), [box(100, 0)]);
    expect(result.dx).toBe(-SNAP_THRESHOLD);
  });

  it('差一个像素超过阈值就不吸', () => {
    const result = snapBounds(box(100 + SNAP_THRESHOLD + 1, 400), [box(100, 0)]);
    expect(result.dx).toBe(0);
  });

  it('中心对中心也吸 —— 两个一样宽的元素叠成一条竖线', () => {
    // 移动的 160 宽在 x=104 → 中心 184；目标 160 宽在 x=100 → 中心 180
    const result = snapBounds(box(104, 400), [box(100, 0)]);
    expect(result.dx).toBe(-4);
  });

  it('右边对左边也吸 —— 排成一行时最常用', () => {
    // 移动的右边 = 100 + 160 + 3 = 263；目标左边 = 260
    const result = snapBounds(box(103, 400, 160), [box(260, 0)]);
    expect(result.dx).toBe(-3);
  });

  it('两条方向各自算，互不影响', () => {
    const result = snapBounds(box(103, 202), [box(100, 200)]);
    expect(result.dx).toBe(-3);
    expect(result.dy).toBe(-2);
  });

  it('多个候选里挑差值最小的那个', () => {
    // 目标 A 左边 100（差 5），目标 B 左边 104（差 1）→ 吸 B
    const result = snapBounds(box(105, 400), [box(100, 0), box(104, 500)]);
    expect(result.dx).toBe(-1);
  });

  it('已经对齐时给 0 偏移，但仍然给一条参考线 —— 让用户看见「这里是对齐的」', () => {
    const result = snapBounds(box(100, 400), [box(100, 0)]);
    expect(result.dx).toBe(0);
    expect(result.guides.some((g) => g.axis === 'x' && g.at === 100)).toBe(true);
  });

  it('没有别的元素时什么都不做', () => {
    expect(snapBounds(box(103, 300), [])).toEqual({ dx: 0, dy: 0, guides: [] });
  });

  it('参考线要覆盖到移动元素和目标元素两端 —— 画出来才知道是谁跟谁对齐了', () => {
    const result = snapBounds(box(103, 300), [box(100, 0)]);
    const guide = result.guides.find((g) => g.axis === 'x');
    expect(guide).toBeDefined();
    expect(guide!.at).toBe(100);
    expect(guide!.from).toBe(0);
    expect(guide!.to).toBe(360);
  });

  it('阈值可以调 —— 放大到 200% 时界面会传更小的世界阈值', () => {
    expect(snapBounds(box(112, 400), [box(100, 0)], 2).dx).toBe(0);
    expect(snapBounds(box(102, 400), [box(100, 0)], 2).dx).toBe(-2);
  });
});

describe('snapResize · 改大小时也吸', () => {
  const other = { x: 200, y: 0, width: 100, height: 100 };

  it('拖右边过去，差 3 像素就吸到对方左边缘', () => {
    const r = snapResize({ x: 0, y: 200, width: 197, height: 50 }, 'e', [other]);
    expect(r.box.x).toBe(0);
    expect(r.box.width).toBe(200);
    expect(r.guides.some((g) => g.axis === 'x' && g.at === 200)).toBe(true);
  });

  it('拖左上角时，右边和下边一点都不许动', () => {
    const r = snapResize({ x: 203, y: 3, width: 100, height: 100 }, 'nw', [other]);
    expect(r.box.x).toBe(200);
    expect(r.box.y).toBe(0);
    // 右边缘 = x + width 保持不变
    expect(r.box.x + r.box.width).toBeCloseTo(303, 6);
    expect(r.box.y + r.box.height).toBeCloseTo(103, 6);
  });

  it('差得远就不吸，盒子原样返回', () => {
    const box = { x: 0, y: 200, width: 100, height: 50 };
    const r = snapResize(box, 'e', [other]);
    expect(r.box).toEqual(box);
    expect(r.guides).toHaveLength(0);
  });

  it('只改上边和下边时不做横向吸附', () => {
    const r = snapResize({ x: 0, y: 0, width: 100, height: 97 }, 's', [other]);
    expect(r.box.x).toBe(0);
    expect(r.box.width).toBe(100);
    expect(r.box.height).toBe(100);
  });

  it('吸到中心线也算 —— 六条参考线都认', () => {
    const r = snapResize({ x: 0, y: 0, width: 100, height: 47 }, 's', [other]);
    expect(r.box.height).toBe(50); // other 的水平中心线 y=50
    expect(r.guides[0]!.at).toBe(50);
  });

  it('没有别的元素时不吸', () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };
    expect(snapResize(box, 'se', []).box).toEqual(box);
  });
});
