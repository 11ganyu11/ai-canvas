import { describe, expect, it } from 'vitest';
import {
  PASTE_STEP,
  buildClipboardPayload,
  buildPasteSpecs,
  loadClipboardPayload,
  saveClipboardPayload,
} from './clipboard';
import { createCanvasStore } from './store';
import type { CanvasElement, ConnectorElement, ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, x: number, y: number, extra: Partial<ShapeElement> = {}): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rounded',
    x,
    y,
    width: 120,
    height: 50,
    rotation: 0,
    text: id,
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
    ...extra,
  };
}

function conn(id: string, fromId: string, toId: string): ConnectorElement {
  return {
    id,
    type: 'connector',
    z: 2,
    from: { kind: 'element', elementId: fromId, anchor: 'right' },
    to: { kind: 'element', elementId: toId, anchor: 'left' },
    routing: 'curve',
    label: '下一步',
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

describe('clipboard · 画布复制粘贴与跨画布支持', () => {
  it('选中两个节点时会自动带出它们之间的内部连线，粘贴后用 ref 重连到新副本', () => {
    const a = shape('a', 100, 100, { linkProjectId: 'p-sub' });
    const b = shape('b', 300, 100);
    const c = shape('c', 500, 100);
    const ab = conn('l1', 'a', 'b');
    const bc = conn('l2', 'b', 'c');
    const all: CanvasElement[] = [a, b, c, ab, bc];

    const payload = buildClipboardPayload([a, b], all, 'p-1')!;
    expect(payload.elements.map((e) => e.id)).toEqual(['a', 'b', 'l1']);

    const specs = buildPasteSpecs(payload, {
      targetProjectId: 'p-1',
      viewport: { x: 0, y: 0, zoom: 1 },
      canvasSize: { width: 1000, height: 800 },
      pasteIndex: 1,
      existingIds: new Set(['a', 'b', 'c', 'l1', 'l2']),
    });

    // 能直接交给 store 一次性创建并完成连线重绑定
    const store = createCanvasStore();
    const patch = store.createElements(specs);
    const added = patch.ops.flatMap((op) => (op.kind === 'add' ? [op.element] : []));
    expect(added).toHaveLength(3);
    const newA = added[0] as ShapeElement;
    const newB = added[1] as ShapeElement;
    const newLine = added[2] as ConnectorElement;
    expect(newA.x).toBe(100 + PASTE_STEP);
    expect(newA.y).toBe(100 + PASTE_STEP);
    expect(newA.linkProjectId).toBe('p-sub');
    expect(newLine.from).toEqual({ kind: 'element', elementId: newA.id, anchor: 'right' });
    expect(newLine.to).toEqual({ kind: 'element', elementId: newB.id, anchor: 'left' });
  });

  it('同画布连续粘贴按 pasteIndex 阶梯错开；跨画布粘贴自动居中到目标视口中央', () => {
    const a = shape('a', 40, 60);
    const payload = buildClipboardPayload([a], [a], 'p-1')!;

    const secondSame = buildPasteSpecs(payload, {
      targetProjectId: 'p-1',
      viewport: { x: 0, y: 0, zoom: 1 },
      canvasSize: { width: 800, height: 600 },
      pasteIndex: 2,
      existingIds: new Set(['a']),
    });
    expect(secondSame[0]?.x).toBe(40 + PASTE_STEP * 2);
    expect(secondSame[0]?.y).toBe(60 + PASTE_STEP * 2);

    const cross = buildPasteSpecs(payload, {
      targetProjectId: 'p-2',
      viewport: { x: 200, y: 100, zoom: 1 },
      canvasSize: { width: 800, height: 600 },
      pasteIndex: 1,
      existingIds: new Set(),
    });
    // 目标视口中心 = (200+400, 100+300) = (600, 400)，元素宽 120 高 50 → 左上角 (540, 375)
    expect(cross[0]?.x).toBe(540);
    expect(cross[0]?.y).toBe(375);
  });

  it('跨画布粘贴悬空端点连线会被安全过滤不抛错，且支持存储序列化读写', () => {
    const a = shape('a', 0, 0);
    const b = shape('b', 200, 0);
    const ab = conn('l1', 'a', 'b');
    const payload = buildClipboardPayload([a, ab], [a, b, ab], 'p-1')!;

    const cross = buildPasteSpecs(payload, {
      targetProjectId: 'p-2',
      viewport: { x: 0, y: 0, zoom: 1 },
      canvasSize: { width: 800, height: 600 },
      pasteIndex: 1,
      existingIds: new Set(),
    });
    expect(cross).toHaveLength(1);
    expect(cross[0]?.type).toBe('shape');

    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
    };
    saveClipboardPayload(payload, storage);
    expect(loadClipboardPayload(storage)?.elements).toHaveLength(2);
  });
});
