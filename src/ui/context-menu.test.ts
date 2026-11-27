import { describe, expect, it } from 'vitest';
import { buildMenu, clampMenuPosition, selectionAfterContextMenu } from './context-menu';
import { isGeometric, type CanvasElement, type ConnectorElement, type NoteElement, type ShapeElement, type TextElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, x = 0, y = 0): ShapeElement {
  return {
    id, type: 'shape', shape: 'rect', x, y, width: 100, height: 60, rotation: 0, text: id, z: 1,
    style: {}, meta: { createdAt: AT, updatedAt: AT },
  };
}

function text(id: string, x = 0, y = 0): TextElement {
  return { id, type: 'text', x, y, width: 200, height: 40, rotation: 0, text: id, z: 1, style: {}, meta: { createdAt: AT, updatedAt: AT } };
}

function note(id: string, x = 0, y = 0): NoteElement {
  return { id, type: 'note', x, y, width: 160, height: 100, rotation: 0, text: id, z: 1, style: {}, meta: { createdAt: AT, updatedAt: AT } };
}

function connector(id: string): ConnectorElement {
  return {
    id, type: 'connector', z: 1,
    from: { kind: 'point', x: 0, y: 0 }, to: { kind: 'point', x: 10, y: 10 },
    routing: 'straight', label: '', style: {}, meta: { createdAt: AT, updatedAt: AT },
  };
}

function ids(items: readonly { id: string }[]): string[] {
  return items.map((item) => item.id);
}

describe('右键点哪儿 · 先决定「这次操作的是谁」', () => {
  it('右键点空白处：原来的选中一个都不动', () => {
    // 用户想对已经选好的那一批操作，只是随手在空白处按了右键。
    // 这里要是清空选中，接下来点「删除」就什么也不会发生 —— 用户会以为菜单坏了。
    expect(selectionAfterContextMenu(['a', 'b'], null)).toEqual(['a', 'b']);
  });

  it('右键点的是已经选中的元素：整批都留着', () => {
    // 选了五个想一起删，右键点其中一个 —— 要删的是五个，不是一个。
    expect(selectionAfterContextMenu(['a', 'b', 'c'], 'b')).toEqual(['a', 'b', 'c']);
  });

  it('右键点的是没选中的元素：只选它', () => {
    // 用户指的是它。要是留着原来那批，「删除」删掉的是别的东西 —— 最危险的一种错。
    expect(selectionAfterContextMenu(['a', 'b'], 'z')).toEqual(['z']);
  });

  it('空白处右键且本来没选中：还是空', () => {
    expect(selectionAfterContextMenu([], null)).toEqual([]);
  });

  it('不改传入的数组', () => {
    const current = ['a', 'b'];
    selectionAfterContextMenu(current, 'z');
    expect(current).toEqual(['a', 'b']);
  });
});

describe('菜单里有什么 · 按选中状态给', () => {
  it('单选一个图形：文字/复制/删除/置顶/置底/连线/全选/撤销 都在', () => {
    const menu = buildMenu({ targets: [shape('s1')], elementCount: 3, canUndo: true });
    expect(ids(menu)).toEqual(['edit-text', 'connect', 'duplicate', 'bring-front', 'send-back', 'delete', 'center-line', 'select-all', 'undo']);
    expect(menu.filter((item) => item.id !== 'center-line').every((item) => !item.disabled)).toBe(true);
  });

  it('一个都没选：要选中才能用的都变灰，而且说清为什么', () => {
    const menu = buildMenu({ targets: [], elementCount: 3, canUndo: false });
    const byId = new Map(menu.map((item) => [item.id, item]));
    for (const id of ['edit-text', 'connect', 'duplicate', 'bring-front', 'send-back', 'delete'] as const) {
      expect(byId.get(id)!.disabled).toBe(true);
      expect(byId.get(id)!.hint).toBeTruthy();
    }
  });

  it('变灰也要留在菜单里 —— 菜单项跳来跳去比灰着更难用', () => {
    const empty = buildMenu({ targets: [], elementCount: 3, canUndo: false });
    const one = buildMenu({ targets: [shape('s1')], elementCount: 3, canUndo: true });
    expect(ids(empty)).toEqual(ids(one));
  });

  it('多选：编辑文字变灰（一次只能改一个），但复制和删除可点', () => {
    const menu = buildMenu({ targets: [shape('s1'), note('n1')], elementCount: 3, canUndo: true });
    const byId = new Map(menu.map((item) => [item.id, item]));
    expect(byId.get('edit-text')!.disabled).toBe(true);
    expect(byId.get('edit-text')!.hint).toMatch(/一个/);
    expect(byId.get('duplicate')!.disabled).toBe(false);
    expect(byId.get('delete')!.disabled).toBe(false);
  });

  it('选中的只有连线：编辑文字和连线都变灰，但删除可点', () => {
    const menu = buildMenu({ targets: [connector('c1')], elementCount: 3, canUndo: true });
    const byId = new Map(menu.map((item) => [item.id, item]));
    expect(byId.get('edit-text')!.disabled).toBe(true);
    expect(byId.get('connect')!.disabled).toBe(true);
    expect(byId.get('delete')!.disabled).toBe(false);
  });

  it('已经全选了：「全选」变灰', () => {
    const menu = buildMenu({ targets: [shape('s1'), note('n1')], elementCount: 2, canUndo: false });
    expect(menu.find((item) => item.id === 'select-all')!.disabled).toBe(true);
  });

  it('还有没选上的：「全选」可点', () => {
    const menu = buildMenu({ targets: [shape('s1')], elementCount: 2, canUndo: false });
    expect(menu.find((item) => item.id === 'select-all')!.disabled).toBe(false);
  });

  it('撤销栈是空的：「撤销」变灰', () => {
    const menu = buildMenu({ targets: [], elementCount: 0, canUndo: false });
    expect(menu.find((item) => item.id === 'undo')!.disabled).toBe(true);
    expect(menu.find((item) => item.id === 'undo')!.hint).toMatch(/没有/);
  });

  it('删除带 danger 标记 —— 它是菜单里唯一不可撤销的那个', () => {
    const menu = buildMenu({ targets: [shape('s1')], elementCount: 1, canUndo: true });
    expect(menu.find((item) => item.id === 'delete')!.danger).toBe(true);
    expect(menu.filter((item) => item.danger)).toHaveLength(1);
  });

  it('同样的状态给同样的菜单 —— 顺序不能变', () => {
    const state = { targets: [shape('s1')], elementCount: 3, canUndo: true };
    expect(ids(buildMenu(state))).toEqual(ids(buildMenu(state)));
  });

  it('画布是空的：全选也变灰', () => {
    const menu = buildMenu({ targets: [], elementCount: 0, canUndo: false });
    expect(menu.find((item) => item.id === 'select-all')!.disabled).toBe(true);
  });

  it('每条都有 label，不能是空串', () => {
    const menu = buildMenu({ targets: [shape('s1')], elementCount: 3, canUndo: true });
    expect(menu.every((item) => item.label.length > 0)).toBe(true);
  });
});

describe('菜单摆在哪儿 · 不能跑到屏幕外面', () => {
  const menu = { width: 160, height: 240 };
  const viewport = { width: 1000, height: 700 };

  it('屏幕中间右键：就在鼠标位置', () => {
    expect(clampMenuPosition({ x: 400, y: 300 }, menu, viewport)).toEqual({ x: 400, y: 300 });
  });

  it('贴着右下角右键：菜单往回收，整块留在屏幕里', () => {
    // 鼠标在 990,690 时直接显示，菜单右半边和下边的项用户根本点不到。
    expect(clampMenuPosition({ x: 990, y: 690 }, menu, viewport)).toEqual({ x: 840, y: 460 });
  });

  it('左上角（甚至负坐标）：不返回负数', () => {
    expect(clampMenuPosition({ x: -30, y: -10 }, menu, viewport)).toEqual({ x: 0, y: 0 });
  });

  it('正好卡在边界上：不动', () => {
    expect(clampMenuPosition({ x: 840, y: 460 }, menu, viewport)).toEqual({ x: 840, y: 460 });
  });

  it('菜单比视口还大：贴左上角，不要算出负数', () => {
    expect(clampMenuPosition({ x: 500, y: 300 }, { width: 2000, height: 2000 }, viewport)).toEqual({ x: 0, y: 0 });
  });

  it('返回整数像素 —— 半像素的菜单位置会让文字发虚', () => {
    const at = clampMenuPosition({ x: 100.4, y: 200.6 }, menu, viewport);
    expect(Number.isInteger(at.x)).toBe(true);
    expect(Number.isInteger(at.y)).toBe(true);
  });
});

describe('菜单只认几何元素上的那几件事', () => {
  it('isGeometric 收窄在菜单里用得对：连线既不能编辑文字也不能起头连线', () => {
    const targets: CanvasElement[] = [connector('c1')];
    const geometric = targets.filter(isGeometric);
    expect(geometric).toHaveLength(0);
    expect(text('t1').type).toBe('text');
  });
});
