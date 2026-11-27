import { describe, expect, it, vi } from 'vitest';
import type { CanvasElement, ShapeElement } from '../types/canvas';
import { describeCanvas, parseLayout, requestLayout } from './ai-layout';
import type { ModelConfig } from './model-config';

function shape(id: string, x: number, y: number, text = ''): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 120,
    height: 60,
    rotation: 0,
    text,
    z: 1,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: null },
  } as unknown as ShapeElement;
}

const elements: CanvasElement[] = [shape('s1', 0, 0, '开始'), shape('s2', 0, 200, '结束')];
const config: ModelConfig = {
  useMock: false,
  baseUrl: '/llm',
  apiKey: 'k',
  model: 'm',
  temperature: 0.2,
};

describe('describeCanvas · 给模型看什么', () => {
  it('每个几何元素一行，带坐标和尺寸', () => {
    const text = describeCanvas(elements);
    expect(text).toContain('s1');
    expect(text).toContain('0,0');
    expect(text).toContain('120x60');
    expect(text).toContain('开始');
  });

  it('连线单独一行 EDGE', () => {
    const withEdge: CanvasElement[] = [
      ...elements,
      {
        id: 'c1',
        type: 'connector',
        from: { kind: 'element', elementId: 's1' },
        to: { kind: 'element', elementId: 's2' },
        routing: 'elbow',
        label: '',
        z: 2,
        style: {},
        meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: null },
      } as unknown as CanvasElement,
    ];
    expect(describeCanvas(withEdge)).toContain('EDGE s1 -> s2');
  });
});

describe('parseLayout · 模型给的坐标能不能用', () => {
  it('正常的 moves 照收', () => {
    expect(parseLayout('{"moves":[{"id":"s1","x":10,"y":20}]}', elements)).toEqual([
      { id: 's1', x: 10, y: 20 },
    ]);
  });

  it('带 Markdown 代码块也认', () => {
    expect(parseLayout('```json\n{"moves":[{"id":"s1","x":1,"y":2}]}\n```', elements)).not.toBeNull();
  });

  it('只给数组也认', () => {
    expect(parseLayout('[{"id":"s2","x":5,"y":6}]', elements)).toEqual([{ id: 's2', x: 5, y: 6 }]);
  });

  it('认不出的 id 丢掉', () => {
    const moves = parseLayout('{"moves":[{"id":"nope","x":1,"y":2},{"id":"s1","x":3,"y":4}]}', elements);
    expect(moves).toEqual([{ id: 's1', x: 3, y: 4 }]);
  });

  it('坐标不是数字的丢掉', () => {
    expect(parseLayout('{"moves":[{"id":"s1","x":"左","y":2}]}', elements)).toBeNull();
  });

  it('坐标离谱的丢掉', () => {
    expect(parseLayout('{"moves":[{"id":"s1","x":999999,"y":2}]}', elements)).toBeNull();
  });

  it('给得太少（不到一半）整体作废', () => {
    const big: CanvasElement[] = [shape('a', 0, 0), shape('b', 0, 0), shape('c', 0, 0), shape('d', 0, 0)];
    expect(parseLayout('{"moves":[{"id":"a","x":1,"y":1}]}', big)).toBeNull();
  });

  it('不是 JSON 就 null', () => {
    expect(parseLayout('这样摆吧：s1 放上面', elements)).toBeNull();
  });
});

describe('requestLayout · 拿不到就退回脚本', () => {
  it('Mock 模式不发请求', async () => {
    const fetchImpl = vi.fn();
    const result = await requestLayout({ config: { ...config, useMock: true }, elements, fetchImpl });
    expect(result).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('没填 key 不发请求', async () => {
    const fetchImpl = vi.fn();
    await requestLayout({ config: { ...config, apiKey: '' }, elements, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('正常返回 moves', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '{"moves":[{"id":"s1","x":7,"y":8}]}' } }] }),
    }));
    const result = await requestLayout({ config, elements, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(result).toEqual([{ id: 's1', x: 7, y: 8 }]);
  });

  it('网络错了不抛，返回 null', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('offline');
    });
    await expect(
      requestLayout({ config, elements, fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).resolves.toBeNull();
  });
});
