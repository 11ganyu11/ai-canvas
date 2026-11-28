import { describe, expect, it } from 'vitest';
import { THUMB_MAX_SHAPES, THUMB_PADDING, buildThumbnail } from './thumbnail';
import { createEmptyDoc, type CanvasDoc, type ConnectorElement, type ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, x = 0, y = 0, width = 100, height = 60): ShapeElement {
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
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

function line(id: string, fromId: string, toId: string): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: fromId, anchor: 'auto' },
    to: { kind: 'element', elementId: toId, anchor: 'auto' },
    routing: 'straight',
    label: '',
    z: 2,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

function docWith(elements: CanvasDoc['elements']): CanvasDoc {
  return { ...createEmptyDoc(), elements };
}

describe('buildThumbnail · 空画布不画东西', () => {
  it('一个元素都没有时返回 null（列表里画占位方块）', () => {
    expect(buildThumbnail(createEmptyDoc())).toBeNull();
  });
});

describe('buildThumbnail · 色块的位置和大小', () => {
  it('一个框：色块就是它的外框', () => {
    const thumb = buildThumbnail(docWith([shape('a', 20, 30, 120, 80)]));
    expect(thumb?.rects).toHaveLength(1);
    expect(thumb?.rects[0]).toMatchObject({ x: 20, y: 30, width: 120, height: 80 });
  });

  it('viewBox 框住所有元素，四周留白', () => {
    const thumb = buildThumbnail(docWith([shape('a', 0, 0), shape('b', 300, 200)]));
    const nums = thumb!.viewBox.split(' ').map(Number);
    expect(nums[0]).toBeLessThanOrEqual(0 - THUMB_PADDING);
    expect(nums[1]).toBeLessThanOrEqual(0 - THUMB_PADDING);
    // 右边界：最远的那个框 x=300 宽 100
    expect(nums[0]! + nums[2]!).toBeGreaterThanOrEqual(400 + THUMB_PADDING);
  });

  it('尺寸是 0 的元素也算进 viewBox，不能出现 0 宽的视口', () => {
    const thumb = buildThumbnail(docWith([shape('a', 50, 50, 0, 0)]));
    const nums = thumb!.viewBox.split(' ').map(Number);
    expect(nums[2]).toBeGreaterThan(0);
    expect(nums[3]).toBeGreaterThan(0);
  });
});

describe('buildThumbnail · 连线画成一条 path', () => {
  it('两端都在画布上时有一条 path', () => {
    const thumb = buildThumbnail(docWith([shape('a', 0, 0), shape('b', 300, 0), line('c1', 'a', 'b')]));
    expect(thumb?.paths).toHaveLength(1);
    expect(thumb?.paths[0]?.d.startsWith('M ')).toBe(true);
  });

  it('直线连接两个框的中心', () => {
    const thumb = buildThumbnail(docWith([shape('a', 0, 0), shape('b', 300, 0), line('c1', 'a', 'b')]));
    // 中心 (50,30) → (350,30)
    expect(thumb?.paths[0]?.d).toContain('50 30');
  });
});

describe('buildThumbnail · 元素太多就截断', () => {
  it(`最多画 ${THUMB_MAX_SHAPES} 个元素`, () => {
    const many = Array.from({ length: THUMB_MAX_SHAPES + 20 }, (_, i) => shape(`s${i}`, i * 10, 0));
    const thumb = buildThumbnail(docWith(many));
    expect(thumb?.rects).toHaveLength(THUMB_MAX_SHAPES);
  });
});