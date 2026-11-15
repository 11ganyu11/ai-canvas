import { useSyncExternalStore } from 'react';
import type { CanvasSnapshot, CanvasStoreApi } from '../types/canvas';

/**
 * 把 CanvasStore 接进 React。
 *
 * 用 useSyncExternalStore 而不是自己写 useEffect + useState，原因是它天然正确：
 * 不会漏掉「订阅之前发生的变化」，也不会在并发渲染下读到撕裂的状态。
 *
 * ⚠️ 它要求 getSnapshot 在状态没变时返回【同一个引用】，否则会无限重渲染。
 * store 里已经缓存了快照，正是为了这一点（store.test.ts 里有对应的回归用例）。
 *
 * 第三个参数是服务端渲染用的；我们只在浏览器跑，传同一个函数即可。
 */
export function useCanvasState(store: CanvasStoreApi): CanvasSnapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
