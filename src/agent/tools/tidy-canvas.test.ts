import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasElement, ShapeElement } from '../../types/canvas';
import { TIDY_TOOL_NAME, tidyCanvasTool } from './tidy-canvas';

const meta = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(id: string, x: number, y: number, z = 1, text = '形状'): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 160,
    height: 60,
    rotation: 0,
    text,
    z,
    style: {},
    meta,
  };
}

function storeWith(elements: CanvasElement[]) {
  return createCanvasStore({
    doc: {
      schemaVersion: 1,
      id: 'doc-tidy',
      title: '整理测试',
      elements,
      viewport: { x: 0, y: 0, zoom: 1 },
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  });
}

async function run(store: ReturnType<typeof storeWith>) {
  return tidyCanvasTool.execute({}, { canvas: store, actor: 'agent:local', now: () => new Date(0) });
}

describe('tidy_canvas · 一键整理', () => {
  it('名字、风险、不需要确认', () => {
    expect(tidyCanvasTool.name).toBe(TIDY_TOOL_NAME);
    expect(tidyCanvasTool.risk).toBe('low');
    expect(tidyCanvasTool.requiresConfirmation).toBe(false);
  });

  it('描述里说清了「只动位置、不增不删、可撤销」', () => {
    expect(tidyCanvasTool.description).toMatch(/不增不删/);
    expect(tidyCanvasTool.description).toMatch(/可撤销/);
  });

  it('参数不是对象时被挡住', () => {
    const result = tidyCanvasTool.validate(5, {
      canvas: storeWith([]),
      actor: 'agent:local',
      now: () => new Date(0),
    });
    expect(result.ok).toBe(false);
  });

  it('空画布什么都不做，也不产生改动', async () => {
    const store = storeWith([]);
    const result = await run(store);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch).toBeNull();
    expect(result.message).toMatch(/整齐/);
  });

  it('乱的画布真的被挪动，并返回一条可撤销的改动', async () => {
    const store = storeWith([
      shape('a', 0, 0, 1, '开始'),
      shape('b', 30, 20, 2, '完全不同的另一件事'),
      shape('c', 10, 8, 3, '开始'),
    ]);
    const positions = (): Array<{ id: string; x: number }> =>
      store.getDoc().elements.map((el) => ({ id: el.id, x: (el as ShapeElement).x }));
    const before = positions();

    const result = await run(store);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.patch).not.toBeNull();
    expect(result.patch?.ops.length).toBeGreaterThan(0);
    expect(result.data.moved).toBeGreaterThan(0);
    // 确实挪过地方
    expect(positions()).not.toEqual(before);

    // 撤销一次就全回去
    store.undo();
    expect(positions()).toEqual(before);
  });

  it('已经整齐时不动，也不写空记录', async () => {
    const store = storeWith([shape('a', 0, 0)]);
    expect((await run(store)).patch).toBeNull();
    const again = await run(store);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.data.moved).toBe(0);
    expect(store.getLog()).toHaveLength(0);
  });

  it('整理完元素之间不重叠', async () => {
    const store = storeWith([
      shape('a', 0, 0),
      shape('b', 5, 3),
      shape('c', 8, 6),
      shape('d', 2, 9),
    ]);
    await run(store);
    const boxes = store
      .listElements()
      .filter((el) => el.type === 'shape')
      .map((el) => el as ShapeShape);
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i] as ShapeShape;
        const b = boxes[j] as ShapeShape;
        const apart =
          a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it('报告的组数说得清分了几摊', async () => {
    const store = storeWith([shape('a', 0, 0, 1, '开始'), shape('b', 0, 40, 2, '阿里云服务器')]);
    const result = await run(store);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.groups).toBe(2);
  });
});

type ShapeShape = ShapeElement;