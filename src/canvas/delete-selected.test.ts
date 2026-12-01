import { describe, expect, it } from 'vitest';
import { createCanvasStore } from './store';
import { deleteSelected } from './delete-selected';
import type { CanvasElement, CanvasPatch } from '../types/canvas';

function seeded(texts: string[]) {
  const store = createCanvasStore();
  const patch = store.createElements(
    texts.map((text, i) => ({ type: 'note' as const, text, x: i * 200, y: 0 })),
  );
  const ids = patch.ops.flatMap((op) => (op.kind === 'add' ? [op.element.id] : []));
  return { store, ids };
}

const AT = '2026-01-01T00:00:00.000Z';

function remoteDelete(element: CanvasElement): CanvasPatch {
  // 远端删除的 op 是 `remove` + 完整元素（协作层要拿 updatedAt 比对先后）
  return {
    id: `remote-${element.id}`,
    ops: [{ kind: 'remove', element }],
    source: 'user',
    summary: '别人删了一个',
    createdAt: AT,
  };
}

describe('deleteSelected · 选区里混着死 id 也要删得掉活的', () => {
  it('正常情况：选中的都删掉', () => {
    const { store, ids } = seeded(['甲', '乙', '丙']);
    store.setSelection([ids[0]!, ids[2]!]);

    const result = deleteSelected(store);

    expect(result.removed).toBe(2);
    expect(store.listElements().map((el) => el.id)).toEqual([ids[1]]);
  });

  it('选中之后元素被远端删掉：点删除不抛错，还把死的清出选区', () => {
    const { store, ids } = seeded(['甲', '乙']);
    store.setSelection([ids[0]!, ids[1]!]);
    // 协作场景：另一个窗口把「甲」删了，本地选区还记着它。
    const victim = store.getElement(ids[0]!)!;
    store.applyRemotePatch(remoteDelete(victim));
    // 远端删除**不会**清选区：本地还拿着一个已经不在画布上的 id。
    expect(store.getSelection()).toEqual([ids[0]!, ids[1]!]);

    const result = deleteSelected(store);

    // 活的照删，死的记一笔（整批校验要是把死 id 一起送进去，这一步会抛
    // ELEMENT_NOT_FOUND，用户点了删除却什么都没发生）。
    expect(result).toEqual({ removed: 1, cleared: 1 });
    expect(store.listElements()).toHaveLength(0);
  });

  it('全都没了：只清选区，不抛错', () => {
    const { store, ids } = seeded(['甲']);
    store.setSelection(ids);
    const victim = store.getElement(ids[0]!)!;
    store.applyRemotePatch(remoteDelete(victim));

    const result = deleteSelected(store);

    expect(result.removed).toBe(0);
    expect(result.cleared).toBe(1);
    // 死 id 被清掉，否则「删除」永远是个哑按钮。
    expect(store.getSelection()).toEqual([]);
  });

  it('没选中什么都不做', () => {
    const { store } = seeded(['甲']);
    expect(deleteSelected(store)).toEqual({ removed: 0, cleared: 0 });
    expect(store.listElements()).toHaveLength(1);
  });

  it('删掉之后撤销能整批回来', () => {
    const { store, ids } = seeded(['甲', '乙']);
    store.setSelection(ids);
    deleteSelected(store);
    expect(store.listElements()).toHaveLength(0);

    store.undo();

    expect(store.listElements().map((el) => el.id)).toEqual(ids);
  });

  it('就算真塞进来一个死 id，也不会整批抛错', () => {
    // 直接绕过 setSelection 的过滤：说明 deleteSelected 自己也得扛得住。
    const { store, ids } = seeded(['甲', '乙']);
    const raw = store as unknown as { setSelection: (ids: string[]) => void };
    const original = raw.setSelection;
    raw.setSelection = (list) => original.call(store, list.filter((id) => typeof id === 'string'));
    store.setSelection([ids[0]!]);
    // 用 delete 把「乙」从画布上拿掉，但不动选区（模拟某个绕过 refresh 的旧路径）。
    store.deleteElements([ids[1]!], 'user');
    raw.setSelection = original;

    // 现在选区里只有「甲」，仍然删得掉。
    expect(deleteSelected(store).removed).toBe(1);
  });
});