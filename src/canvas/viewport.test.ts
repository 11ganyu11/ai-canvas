/* ============================================================================
 * 视口变换 —— 渲染层唯一允许做「世界坐标 ↔ 屏幕坐标」换算的地方
 * ============================================================================
 * 契约（docs/CONTRACT.md §2-①）：元素坐标全是世界坐标，换算只发生在渲染层。
 * 这个文件就是那个「渲染层」的数学部分，所以它必须是纯函数、必须被测到。
 *
 * 约定（冻结）：
 *   screenX = (worldX - viewport.x) * zoom
 *   worldX  = screenX / zoom + viewport.x
 * 也就是 viewport.x / y 是「画布视口左上角对应的世界坐标」，zoom 是「一个世界单位几像素」。
 * ========================================================================== */
import { describe, expect, it } from 'vitest';
import type { Bounds, Viewport } from '../types/canvas';
import {
  MAX_WHEEL_DELTA,
  MAX_ZOOM,
  MIN_ZOOM,
  boundsToScreen,
  clampZoom,
  fitBounds,
  screenToWorld,
  wheelZoomFactor,
  visibleWorldRect,
  worldToScreen,
  zoomAt,
} from './viewport';

const vp = (x: number, y: number, zoom: number): Viewport => ({ x, y, zoom });

describe('worldToScreen', () => {
  it('不平移不缩放时原样返回', () => {
    expect(worldToScreen({ x: 10, y: 20 }, vp(0, 0, 1))).toEqual({ x: 10, y: 20 });
  });

  it('平移：视口原点移走了多少，屏幕坐标就减多少', () => {
    expect(worldToScreen({ x: 150, y: 80 }, vp(100, 50, 1))).toEqual({ x: 50, y: 30 });
  });

  it('缩放：屏幕坐标乘 zoom', () => {
    expect(worldToScreen({ x: 10, y: 20 }, vp(0, 0, 2))).toEqual({ x: 20, y: 40 });
  });

  it('先平移再缩放（顺序不能反）', () => {
    // (150-100)*2 = 100，(80-50)*2 = 60
    expect(worldToScreen({ x: 150, y: 80 }, vp(100, 50, 2))).toEqual({ x: 100, y: 60 });
  });

  it('世界坐标在视口左上方时为负数，不能 clamp 到 0', () => {
    expect(worldToScreen({ x: 0, y: 0 }, vp(100, 50, 1))).toEqual({ x: -100, y: -50 });
  });

  it('不修改传入的点', () => {
    const point = { x: 10, y: 20 };
    worldToScreen(point, vp(5, 5, 3));
    expect(point).toEqual({ x: 10, y: 20 });
  });
});

describe('screenToWorld', () => {
  it('是 worldToScreen 的逆运算（往返回到原值）', () => {
    const viewports = [vp(0, 0, 1), vp(100, 50, 2), vp(-30, 12, 0.5)];
    const points = [
      { x: 0, y: 0 },
      { x: 123.5, y: -47.25 },
    ];
    for (const v of viewports) {
      for (const p of points) {
        const back = screenToWorld(worldToScreen(p, v), v);
        expect(back.x).toBeCloseTo(p.x, 10);
        expect(back.y).toBeCloseTo(p.y, 10);
      }
    }
  });

  it('缩放时要先除 zoom 再加平移', () => {
    expect(screenToWorld({ x: 100, y: 60 }, vp(100, 50, 2))).toEqual({ x: 150, y: 80 });
  });
});

describe('boundsToScreen', () => {
  it('只换算左上角，宽高按 zoom 缩放', () => {
    expect(boundsToScreen({ x: 150, y: 80, width: 160, height: 60 }, vp(100, 50, 2))).toEqual({
      x: 100,
      y: 60,
      width: 320,
      height: 120,
    });
  });

  it('zoom 为 1 时只做平移', () => {
    expect(boundsToScreen({ x: 120, y: 140, width: 160, height: 60 }, vp(100, 50, 1))).toEqual({
      x: 20,
      y: 90,
      width: 160,
      height: 60,
    });
  });
});

describe('clampZoom', () => {
  it('低于下限就抬到下限', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(0.001)).toBe(MIN_ZOOM);
  });

  it('高于上限就压到上限', () => {
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
  });

  it('范围内原样返回', () => {
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(MIN_ZOOM)).toBe(MIN_ZOOM);
    expect(clampZoom(MAX_ZOOM)).toBe(MAX_ZOOM);
  });

  it('非有限数当作下限处理（NaN 传下去会让整块画布消失）', () => {
    expect(clampZoom(Number.NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(MAX_ZOOM);
  });
});

describe('zoomAt', () => {
  it('光标下的那个世界点，缩放前后停在原地', () => {
    const before = vp(0, 0, 1);
    const cursor = { x: 200, y: 100 };
    const worldUnderCursor = screenToWorld(cursor, before);

    const after = zoomAt(before, cursor, 2);
    expect(after.zoom).toBe(2);
    const stillThere = screenToWorld(cursor, after);
    expect(stillThere.x).toBeCloseTo(worldUnderCursor.x, 10);
    expect(stillThere.y).toBeCloseTo(worldUnderCursor.y, 10);
  });

  it('缩小时的平移量按算出来的值走（不是简单地把 x/y 乘 zoom）', () => {
    // world under (200,100) = (200,100)。newX = 200 - 200/0.5 = -200
    expect(zoomAt(vp(0, 0, 1), { x: 200, y: 100 }, 0.5)).toEqual({ x: -200, y: -100, zoom: 0.5 });
  });

  it('放大时同理', () => {
    expect(zoomAt(vp(0, 0, 1), { x: 200, y: 100 }, 2)).toEqual({ x: 100, y: 50, zoom: 2 });
  });

  it('视口已经平移过，光标点依然不动', () => {
    const before = vp(100, 50, 2);
    const cursor = { x: 300, y: 130 };
    const worldUnderCursor = screenToWorld(cursor, before);

    const after = zoomAt(before, cursor, 4);
    const stillThere = screenToWorld(cursor, after);
    expect(stillThere.x).toBeCloseTo(worldUnderCursor.x, 10);
    expect(stillThere.y).toBeCloseTo(worldUnderCursor.y, 10);
  });

  it('zoom 被 clamp 到上限时，光标点同样不动', () => {
    const before = vp(0, 0, 1);
    const cursor = { x: 200, y: 100 };
    const after = zoomAt(before, cursor, 1000);

    expect(after.zoom).toBe(MAX_ZOOM);
    const stillThere = screenToWorld(cursor, after);
    expect(stillThere.x).toBeCloseTo(200, 6);
    expect(stillThere.y).toBeCloseTo(100, 6);
  });

  it('不修改传入的 viewport', () => {
    const before = vp(0, 0, 1);
    zoomAt(before, { x: 200, y: 100 }, 4);
    expect(before).toEqual({ x: 0, y: 0, zoom: 1 });
  });
});

describe('visibleWorldRect', () => {
  it('原点就是 viewport 的 x / y', () => {
    const rect = visibleWorldRect(vp(200, 100, 1), { width: 800, height: 600 });
    expect(rect.x).toBe(200);
    expect(rect.y).toBe(100);
  });

  it('宽高 = 画布像素尺寸 / zoom（放大后能看见的世界变小）', () => {
    expect(visibleWorldRect(vp(200, 100, 2), { width: 800, height: 600 })).toEqual({
      x: 200,
      y: 100,
      width: 400,
      height: 300,
    });
  });

  it('缩小后能看见更大的世界', () => {
    expect(visibleWorldRect(vp(0, 0, 0.5), { width: 800, height: 600 })).toEqual({
      x: 0,
      y: 0,
      width: 1600,
      height: 1200,
    });
  });

  it('返回的四元组能直接喂给 boundsIntersect（形状必须一致）', () => {
    const rect: Bounds = visibleWorldRect(vp(0, 0, 1), { width: 800, height: 600 });
    expect(Object.keys(rect).sort()).toEqual(['height', 'width', 'x', 'y']);
  });
});

describe('fitBounds · 把一块内容装进屏幕', () => {
  const screen = { width: 1000, height: 600 };

  it('装进去之后再算回屏幕坐标，四面都在可视区里', () => {
    const bounds = { x: 200, y: 100, width: 4000, height: 2000 };
    const viewport = fitBounds(bounds, screen);
    const onScreen = boundsToScreen(bounds, viewport);
    expect(onScreen.x).toBeGreaterThanOrEqual(0);
    expect(onScreen.y).toBeGreaterThanOrEqual(0);
    expect(onScreen.x + onScreen.width).toBeLessThanOrEqual(screen.width);
    expect(onScreen.y + onScreen.height).toBeLessThanOrEqual(screen.height);
  });

  it('内容居中：左边和右边的留白一样宽', () => {
    const bounds = { x: 200, y: 100, width: 4000, height: 800 };
    const viewport = fitBounds(bounds, screen);
    const onScreen = boundsToScreen(bounds, viewport);
    const left = onScreen.x;
    const right = screen.width - (onScreen.x + onScreen.width);
    expect(Math.abs(left - right)).toBeLessThan(0.001);
  });

  it('只缩小不放大 —— 内容比屏幕小的时候保持 1 倍，不会突然放大', () => {
    expect(fitBounds({ x: 0, y: 0, width: 100, height: 80 }, screen).zoom).toBe(1);
  });

  it('内容为零尺寸（一个点）时不会算出 Infinity', () => {
    const viewport = fitBounds({ x: 10, y: 10, width: 0, height: 0 }, screen);
    expect(Number.isFinite(viewport.x)).toBe(true);
    expect(Number.isFinite(viewport.y)).toBe(true);
    expect(Number.isFinite(viewport.zoom)).toBe(true);
    expect(viewport.zoom).toBeGreaterThan(0);
  });

  it('缩放不会超过 MAX_ZOOM，也不会低于 MIN_ZOOM —— 一张一万宽的大图也要看得见', () => {
    const huge = fitBounds({ x: 0, y: 0, width: 100000, height: 100000 }, screen);
    expect(huge.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    const tiny = fitBounds({ x: 0, y: 0, width: 1, height: 1 }, screen, { maxZoom: 8 });
    expect(tiny.zoom).toBeLessThanOrEqual(MAX_ZOOM);
  });
});

describe('wheelZoomFactor · 滚一格该放大多少', () => {
  it('鼠标一格（deltaY 100）大约 8% —— 十格才走到一半多一点', () => {
    const factor = wheelZoomFactor(-100);
    expect(factor).toBeGreaterThan(1.05);
    expect(factor).toBeLessThan(1.12);
  });

  it('往回滚一格是同样幅度地缩小，两格来回能回到原处附近', () => {
    const inn = wheelZoomFactor(-100);
    const out = wheelZoomFactor(100);
    expect(out).toBeLessThan(0.97);
    expect(inn * out).toBeCloseTo(1, 6);
  });

  it('十格连续放大后仍然不到 2.2 倍 —— 微调得动', () => {
    let zoom = 1;
    for (let i = 0; i < 10; i += 1) zoom *= wheelZoomFactor(-100);
    expect(zoom).toBeGreaterThan(1.8);
    expect(zoom).toBeLessThan(2.3);
  });

  it('触控板捏合（ctrlKey）用小 delta 也能看见变化，但不会一下跳很远', () => {
    const pinch = wheelZoomFactor(-3, true);
    expect(pinch).toBeGreaterThan(1.005);
    expect(pinch).toBeLessThan(1.05);
  });

  it('一格送进来 500 的鼠标，不会一下放大一倍多 —— 单次步长有上限', () => {
    expect(wheelZoomFactor(-500)).toBe(wheelZoomFactor(-MAX_WHEEL_DELTA));
    expect(wheelZoomFactor(-500)).toBeLessThan(1.2);
  });

  it('永远是正数，坏输入也不返回 NaN', () => {
    expect(wheelZoomFactor(Number.NaN)).toBe(1);
    expect(wheelZoomFactor(0)).toBe(1);
  });
});
