import { describe, expect, it } from 'vitest';
import { DUPLICATE_OFFSET, duplicateSpecs, reorderZ } from './element-ops';
import type { ConnectorElement, NoteElement, ShapeElement, TextElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, z: number, x = 0, y = 0): ShapeElement {
  return {
    id, type: 'shape', shape: 'rect', x, y, width: 100, height: 60, rotation: 0, text: id, z,
    style: { color: '#111' }, meta: { createdAt: AT, updatedAt: AT },
  };
}

function text(id: string, z: number, x = 0, y = 0): TextElement {
  return {
    id, type: 'text', x, y, width: 200, height: 40, rotation: 0, text: `文字 ${id}`, z,
    autoSize: false, style: {}, meta: { createdAt: AT, updatedAt: AT },
  };
}

function note(id: string, z: number, x = 0, y = 0): NoteElement {
  return { id, type: 'note', x, y, width: 160, height: 100, rotation: 0, text: id, z, style: {}, meta: { createdAt: AT, updatedAt: AT } };
}

function connector(id: string, z: number, from: string, to: string): ConnectorElement {
  return {
    id, type: 'connector', z,
    from: { kind: 'element', elementId: from, anchor: 'bottom' },
    to: { kind: 'element', elementId: to, anchor: 'top' },
    routing: 'orthogonal', label: '是', style: {}, meta: { createdAt: AT, updatedAt: AT },
  };
}

describe('复制一份 · 元素变成创建用的 spec', () => {
  it('图形：一样的大小和内容，位置挪开一点', () => {
    const [spec] = duplicateSpecs([shape('s1', 1, 100, 200)]);
    expect(spec).toMatchObject({ type: 'shape', shape: 'rect', x: 100 + DUPLICATE_OFFSET, y: 200 + DUPLICATE_OFFSET, width: 100, height: 60, rotation: 0, text: 's1' });
  });

  it('复制出来的 spec 不带 id —— id 只能由 store 生成', () => {
    // 冻结约定第 2 条。自己编一个 id 塞进去，第二次复制就会撞车。
    const [spec] = duplicateSpecs([shape('s1', 1)]);
    expect('id' in spec!).toBe(false);
    expect('ref' in spec!).toBe(false);
  });

  it('文本：连 autoSize 一起带过去', () => {
    const [spec] = duplicateSpecs([text('t1', 1)]);
    expect(spec).toMatchObject({ type: 'text', text: '文字 t1', autoSize: false });
  });

  it('便签也是一样', () => {
    const [spec] = duplicateSpecs([note('n1', 1, 50, 60)]);
    expect(spec).toMatchObject({ type: 'note', x: 50 + DUPLICATE_OFFSET, y: 60 + DUPLICATE_OFFSET, text: 'n1' });
  });

  it('连线：端点照旧指着原来那两个元素，标签也带着', () => {
    // 复制一条线，得到的应该是「同样两个节点之间的另一条线」，
    // 而不是一条指向某个不存在的东西的线。
    const [spec] = duplicateSpecs([connector('c1', 2, 's1', 's2')]);
    expect(spec).toMatchObject({
      type: 'connector', label: '是', routing: 'orthogonal',
      from: { id: 's1', anchor: 'bottom' }, to: { id: 's2', anchor: 'top' },
    });
    expect(spec!.x).toBeUndefined();
  });

  it('连线指向坐标点（不是元素）时，那个点也照样复制', () => {
    const pinned: ConnectorElement = { ...connector('c9', 3, 's1', 's2'), from: { kind: 'point', x: 7, y: 8 } };
    const [spec] = duplicateSpecs([pinned]);
    expect(spec!.from).toEqual({ x: 7, y: 8 });
  });

  it('一次复制多个：顺序和传进来的一样', () => {
    const specs = duplicateSpecs([shape('a', 1), note('b', 2), text('c', 3)]);
    expect(specs.map((s) => s.type)).toEqual(['shape', 'note', 'text']);
  });

  it('style 是副本 —— 改复制品不会动到原型', () => {
    const origin = shape('s1', 1);
    const [spec] = duplicateSpecs([origin]);
    spec!.style!.color = '#fff';
    expect(origin.style.color).toBe('#111');
  });

  it('偏移量可以指定，0 就是不挪', () => {
    const [spec] = duplicateSpecs([shape('s1', 1, 10, 20)], 0);
    expect(spec).toMatchObject({ x: 10, y: 20 });
  });

  it('空输入给空数组，不炸', () => {
    expect(duplicateSpecs([])).toEqual([]);
  });
});

describe('改层级 · 只在真的需要动的时候动', () => {
  const stack = [shape('a', 0), shape('b', 1), shape('c', 2)];

  it('移到最上层：选中的排到最后，z 比所有人都大', () => {
    expect(reorderZ(stack, ['a'], 'front')).toEqual([{ id: 'a', z: 3 }]);
  });

  it('移到最下层：z 比所有人都小', () => {
    expect(reorderZ(stack, ['c'], 'back')).toEqual([{ id: 'c', z: -1 }]);
  });

  it('已经在最上层：什么都不改 —— 不要为了「点了没反应」写一条空 patch', () => {
    // 每点一次菜单就留一条「移动了 1 个元素」的空记录，撤销栈会被灌满。
    expect(reorderZ(stack, ['c'], 'front')).toEqual([]);
  });

  it('已经在最下层：什么都不改', () => {
    expect(reorderZ(stack, ['a'], 'back')).toEqual([]);
  });

  it('多选时保持它们之间的相对顺序', () => {
    // a、b 一起移到最上层，a 还是该在 b 下面。
    expect(reorderZ(stack, ['a', 'b'], 'front')).toEqual([
      { id: 'a', z: 3 },
      { id: 'b', z: 4 },
    ]);
  });

  it('传进来的顺序不影响结果，按当前 z 排', () => {
    expect(reorderZ(stack, ['b', 'a'], 'front')).toEqual([
      { id: 'a', z: 3 },
      { id: 'b', z: 4 },
    ]);
  });

  it('没选中的元素一个都不返回 —— 它们不该被顺手改掉', () => {
    const changes = reorderZ([shape('a', 0), shape('b', 5), shape('c', 9)], ['a'], 'front');
    expect(changes.map((c) => c.id)).toEqual(['a']);
  });

  it('选中的已经是「不连续」的一批也能一起挪上来', () => {
    const changes = reorderZ([shape('a', 0), shape('b', 10), shape('c', 20)], ['a', 'c'], 'front');
    expect(changes).toEqual([
      { id: 'a', z: 21 },
      { id: 'c', z: 22 },
    ]);
  });

  it('全选：顺序没有变化可言，直接不改', () => {
    expect(reorderZ(stack, ['a', 'b', 'c'], 'front')).toEqual([]);
  });

  it('空选中：不改', () => {
    expect(reorderZ(stack, [], 'front')).toEqual([]);
  });

  it('不改传入的数组', () => {
    const input = [shape('a', 0), shape('b', 1)];
    const snapshot = JSON.stringify(input);
    reorderZ(input, ['a'], 'front');
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});
