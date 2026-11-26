import { describe, expect, it } from 'vitest';

import type { CanvasElement, ConnectorElement, NoteElement, ShapeElement, TextElement } from '../types/canvas';
import { planTidy, SIMILAR_RATIO, TIDY_CLUSTER_GAP, TIDY_GAP_Y } from './tidy';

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

function note(id: string, x: number, y: number, z = 1, text = '便签'): NoteElement {
  return { id, type: 'note', x, y, width: 200, height: 120, rotation: 0, text, z, style: {}, meta };
}

function text(id: string, x: number, y: number, z = 1, content = '标题'): TextElement {
  return { id, type: 'text', x, y, width: 320, height: 44, rotation: 0, text: content, z, style: {}, meta };
}

function connector(id: string, from: string, to: string, z = 1): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: from, anchor: 'bottom' },
    to: { kind: 'element', elementId: to, anchor: 'top' },
    routing: 'orthogonal',
    label: '',
    z,
    style: {},
    meta,
  };
}

/** 任意两个盒子的矩形是否相交（只判重叠，不算贴边）。 */
function overlaps(elements: readonly CanvasElement[]): string[] {
  const hits: string[] = [];
  for (let i = 0; i < elements.length; i += 1) {
    for (let j = i + 1; j < elements.length; j += 1) {
      const a = elements[i] as CanvasElement & { x: number; y: number; width: number; height: number };
      const b = elements[j] as CanvasElement & { x: number; y: number; width: number; height: number };
      const sep = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      if (!sep) hits.push(`${a.id}/${b.id}`);
    }
  }
  return hits;
}

function applyMoves(elements: readonly CanvasElement[], moves: { id: string; x: number; y: number }[]): CanvasElement[] {
  const byId = new Map(moves.map((move) => [move.id, move]));
  return elements.map((el) => {
    const move = byId.get(el.id);
    return move === undefined ? el : { ...el, x: move.x, y: move.y };
  });
}

describe('planTidy · 分组', () => {
  it('空画布什么都不做', () => {
    expect(planTidy([])).toEqual({ moves: [], clusters: [] });
  });

  it('只有一个元素且已经在原点 —— 不用动', () => {
    const plan = planTidy([shape('a', 0, 0)]);
    expect(plan.moves).toEqual([]);
    expect(plan.clusters).toHaveLength(1);
  });

  it('连线连着的两个元素归到一伙', () => {
    const els = [shape('a', 0, 0), shape('b', 600, 400), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.ids.sort()).toEqual(['a', 'b']);
  });

  it('文字相似的两张便签归到一伙 —— 这就是「相同的信息放在一块」', () => {
    const els = [
      note('n1', 0, 0, 1, '连续失败 3 次锁定账号'),
      note('n2', 900, 700, 2, '连续失败 5 次锁定账号'),
    ];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(1);
  });

  it('完全不同的两段文字分开放', () => {
    const els = [
      shape('a', 0, 0, 1, '开始'),
      shape('b', 0, 300, 2, '阿里云服务器'),
    ];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(2);
  });

  it('类型不同就算文字一样也不并到一伙 —— 便签和矩形是两种东西', () => {
    const els = [shape('a', 0, 0), note('b', 500, 500), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    // 有连线，所以是一伙（连线优先于类型）
    expect(plan.clusters).toHaveLength(1);
    const loose = planTidy([shape('a', 0, 0), note('b', 500, 500)]);
    expect(loose.clusters).toHaveLength(2);
  });

  it('组按最小 z 排 —— 用户叠放的顺序有点含义，别打乱', () => {
    const els = [shape('late', 0, 0, 9, '乙'), shape('early', 0, 40, 1, '甲')];
    const plan = planTidy(els);
    expect(plan.clusters[0]?.ids).toEqual(['early']);
  });

  it('连线不产生位移 —— 它没有自己的坐标', () => {
    const els = [shape('a', 0, 0), shape('b', 0, 200), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    expect(plan.moves.map((move) => move.id)).not.toContain('c');
  });
});

describe('planTidy · 排版', () => {
  it('整理完元素之间不重叠', () => {
    const els = [
      shape('a', 0, 0),
      shape('b', 30, 20),
      shape('c', 10, 40),
      note('d', 0, 0),
      text('e', 500, 500),
    ];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves);
    expect(overlaps(after)).toEqual([]);
  });

  it('组与组的竖直距离比组内行距大一档 —— 才看得出是两回事', () => {
    const els = [shape('a', 0, 0, 1, '开始'), shape('b', 0, 100, 2, '完全不同的另一件事')];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves);
    const first = after.find((el) => el.id === 'a') as ShapeElement;
    const second = after.find((el) => el.id === 'b') as ShapeElement;
    const gap = second.y - (first.y + first.height);
    expect(gap).toBeGreaterThan(TIDY_GAP_Y);
    expect(gap).toBeGreaterThanOrEqual(TIDY_CLUSTER_GAP - 1);
  });

  it('各组左边对齐 —— 一列一列看着才整齐', () => {
    const els = [shape('a', 0, 0, 1, '开始'), shape('b', 40, 300, 2, '另一件事')];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves);
    expect((after.find((el) => el.id === 'a') as ShapeElement).x).toBe(
      (after.find((el) => el.id === 'b') as ShapeElement).x,
    );
  });

  it('位置都是整数 —— 半像素的字会发虚', () => {
    const plan = planTidy([shape('a', 3.7, 4.2), note('b', 8.9, 9.1)]);
    for (const move of plan.moves) {
      expect(Number.isInteger(move.x)).toBe(true);
      expect(Number.isInteger(move.y)).toBe(true);
    }
  });

  it('只移动真的需要动的 —— 每点一次都写一批空记录会灌满撤销栈', () => {
    const els = [shape('a', 0, 0)];
    const once = planTidy(els);
    const twice = planTidy(applyMoves(els, once.moves));
    expect(twice.moves).toEqual([]);
  });

  it('同样的输入永远同样的结果', () => {
    const els = [shape('a', 0, 0), shape('b', 500, 30, 2, '乙'), note('c', 10, 10)];
    expect(planTidy(els)).toEqual(planTidy(els));
  });

  it('一伙很多元素时按网格排，不会排成一行', () => {
    const els = ['a', 'b', 'c', 'd', 'e'].map((id, index) => shape(id, index * 10, index * 10, index, `同一类 ${id}`));
    const plan = planTidy(els, { columns: 3 });
    const after = applyMoves(els, plan.moves) as ShapeElement[];
    const rows = new Set(after.map((el) => el.y));
    expect(rows.size).toBeGreaterThan(1);
  });

  it('标签说得清是几个什么东西', () => {
    const plan = planTidy([note('n1', 0, 0), note('n2', 400, 400)]);
    expect(plan.clusters[0]?.label).toContain('便签');
  });
});

describe('planTidy · 常量', () => {
  it('相似度阈值不该低到「随便两句话都算像」', () => {
    expect(SIMILAR_RATIO).toBeGreaterThan(0.2);
    expect(SIMILAR_RATIO).toBeLessThan(0.6);
  });
});