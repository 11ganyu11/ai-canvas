import type { CanvasStoreApi, ElementId } from '../types/canvas';

/**
 * 删掉「当前选中的那些」，跳过已经不在画布上的 id。
 *
 * 为什么不能直接 `deleteElements(selection)`：选区是快照，用户可能先删了其中
 * 一个、或者撤销把元素撤没了，选区里就留着死 id。`deleteElements` 是整批校验的
 * —— 有一个死 id 就整批抛 `ELEMENT_NOT_FOUND`，用户点删除反而什么都没发生。
 *
 * 返回值只用于测试和日志：真删掉了几个。
 */
export function deleteSelected(store: CanvasStoreApi): { removed: number; cleared: number } {
  const selected: readonly ElementId[] = store.getSelection();
  if (selected.length === 0) return { removed: 0, cleared: 0 };

  const alive = selected.filter((id) => store.getElement(id) !== undefined);
  if (alive.length === 0) {
    // 全都没了：把死 id 从选区里清掉，否则「删除」永远是个哑按钮。
    store.setSelection([]);
    return { removed: 0, cleared: selected.length };
  }

  store.deleteElements(alive, 'user');
  return { removed: alive.length, cleared: selected.length - alive.length };
}