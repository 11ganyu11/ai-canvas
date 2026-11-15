/**
 * 几何原语契约测试 —— 相对定位 与 包围盒相交。
 *
 * 这两个函数是补进契约 v1 的，起因（2026-11-15）：
 *   1. 大模型算不准绝对像素坐标 —— tldraw 的 agent starter kit 为此要把坐标
 *      做 offset 偏移 + 四舍五入再反算（applyOffsetToVec / roundShape）。
 *      所以 CreateElementSpec 必须支持「放在某个元素的下方」这种相对说法。
 *   2. queryElements({ within }) 需要一个「相交」判定。相切算不算相交？
 *      三个人各写一版必然漂移，所以算法住在契约里。
 *
 * 算法住在契约里（和 endpointPoint 一样），store 只负责编排 —— 这样 store
 * 不会因为它不拥有的布局规则而变胖，而算法本身可以被单独测。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  boundsIntersect,
  getElementBounds,
  resolveRelativePosition,
  type Bounds,
  type CanvasDoc,
  type CanvasElement,
  type ElementId,
} from './canvas';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

const doc = JSON.parse(
  readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8'),
) as CanvasDoc;

const byId = new Map<ElementId, CanvasElement>(doc.elements.map((el) => [el.id, el]));

/** fixture 里的 s2「凭证有效？」= 160×80 的菱形，左上角在 (120, 260)。 */
const s2 = getElementBounds(byId.get('s2')!);
/** 一个「新建节点」的典型尺寸。 */
const SIZE = { width: 160, height: 60 };

describe('resolveRelativePosition · 默认 gap = 40', () => {
  it('below：水平居中对齐锚点，落在锚点下沿之外', () => {
    expect(resolveRelativePosition(s2, SIZE, 'below')).toEqual({ x: 120, y: 380 });
  });

  it('above：水平居中，落在锚点上沿之外', () => {
    expect(resolveRelativePosition(s2, SIZE, 'above')).toEqual({ x: 120, y: 160 });
  });

  it('right：垂直居中对齐锚点，落在锚点右沿之外', () => {
    expect(resolveRelativePosition(s2, SIZE, 'right')).toEqual({ x: 320, y: 270 });
  });

  it('left：垂直居中，落在锚点左沿之外（允许负坐标）', () => {
    expect(resolveRelativePosition(s2, SIZE, 'left')).toEqual({ x: -80, y: 270 });
  });

  it('inside：在锚点内居中', () => {
    expect(resolveRelativePosition(s2, SIZE, 'inside')).toEqual({ x: 120, y: 270 });
  });
});

describe('resolveRelativePosition · 显式 gap', () => {
  it('gap = 12 时 below 贴着锚点下沿 12px', () => {
    expect(resolveRelativePosition(s2, SIZE, 'below', 12)).toEqual({ x: 120, y: 352 });
  });

  it('gap = 12 时 right 贴着锚点右沿 12px', () => {
    expect(resolveRelativePosition(s2, SIZE, 'right', 12)).toEqual({ x: 292, y: 270 });
  });

  it('gap = 0 时紧贴锚点，不重叠', () => {
    expect(resolveRelativePosition(s2, SIZE, 'below', 0)).toEqual({ x: 120, y: 340 });
    expect(resolveRelativePosition(s2, SIZE, 'right', 0)).toEqual({ x: 280, y: 270 });
  });

  it('inside 忽略 gap（这是刻意的：内部居中与间距无关）', () => {
    expect(resolveRelativePosition(s2, SIZE, 'inside', 999)).toEqual({ x: 120, y: 270 });
  });
});

describe('resolveRelativePosition · 纯函数性质', () => {
  it('不修改传入的 bounds 与 size', () => {
    const anchor: Bounds = { x: 0, y: 0, width: 100, height: 100 };
    const size = { width: 50, height: 50 };
    const anchorCopy = { ...anchor };
    const sizeCopy = { ...size };
    resolveRelativePosition(anchor, size, 'below');
    expect(anchor).toEqual(anchorCopy);
    expect(size).toEqual(sizeCopy);
  });

  it('below 的结果包围盒与锚点包围盒不相交（gap >= 0）', () => {
    const pos = resolveRelativePosition(s2, SIZE, 'below');
    const box: Bounds = { ...pos, ...SIZE };
    expect(boundsIntersect(s2, box)).toBe(false);
  });
});

describe('boundsIntersect', () => {
  const a: Bounds = { x: 0, y: 0, width: 100, height: 100 };

  it('部分重叠 → true', () => {
    expect(boundsIntersect(a, { x: 50, y: 50, width: 100, height: 100 })).toBe(true);
  });

  it('完全包含 → true', () => {
    expect(boundsIntersect(a, { x: 10, y: 10, width: 20, height: 20 })).toBe(true);
  });

  it('边相切 → true（闭区间语义，与 boundsDistance === 0 保持一致）', () => {
    // ⚠️ 四个方向都要测。boundsIntersect 内部是四个比较，每个负责一个方向：
    //      ① a.x <= b.x + b.width   —— 管「b 在 a 左边且贴着」
    //      ② b.x <= a.x + a.width   —— 管「b 在 a 右边且贴着」
    //      ③ a.y <= b.y + b.height  —— 管「b 在 a 上边且贴着」
    //      ④ b.y <= a.y + a.height  —— 管「b 在 a 下边且贴着」
    //    只测右下两个方向时，变异测试实测 4 个比较里只有 ②④ 能被抓住，
    //    ①③ 改成开区间（`<`）测试照样全绿 —— 左上相切会静默判成不相交。
    expect(boundsIntersect(a, { x: 100, y: 0, width: 100, height: 100 })).toBe(true); // 右，戳 ②
    expect(boundsIntersect(a, { x: -100, y: 0, width: 100, height: 100 })).toBe(true); // 左，戳 ①
    expect(boundsIntersect(a, { x: 0, y: 100, width: 100, height: 100 })).toBe(true); // 下，戳 ④
    expect(boundsIntersect(a, { x: 0, y: -100, width: 100, height: 100 })).toBe(true); // 上，戳 ③
    // 角对角相切：四条边同时贴住，四个比较一起过
    expect(boundsIntersect(a, { x: 100, y: 100, width: 100, height: 100 })).toBe(true);
    expect(boundsIntersect(a, { x: -100, y: -100, width: 100, height: 100 })).toBe(true);
  });

  it('水平分离 → false', () => {
    expect(boundsIntersect(a, { x: 101, y: 0, width: 100, height: 100 })).toBe(false);
  });

  it('垂直分离 → false', () => {
    expect(boundsIntersect(a, { x: 0, y: 101, width: 100, height: 100 })).toBe(false);
  });

  it('对称：交换两参数结果不变', () => {
    const b: Bounds = { x: 80, y: 30, width: 50, height: 50 };
    expect(boundsIntersect(a, b)).toBe(boundsIntersect(b, a));
  });

  it('自己与自己相交 → true（非空盒）', () => {
    expect(boundsIntersect(a, a)).toBe(true);
  });
});
