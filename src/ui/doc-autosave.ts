/**
 * 自动保存的「开关」只有一个，谁也别自己去拔。
 *
 * 事故现场：删掉一个**不是当前**的项目时，代码先把自动保存停掉
 * （`autosaveRef.current?.(); autosaveRef.current = null`），然后在
 * 「不是当前项目」这个分支里直接 return —— currentProjectId 没变，
 * 负责重新挂载的 effect 也就不会重跑。结果是自动保存永久停摆：
 * 之后画的每一笔都只在内存里，刷新就没了。
 *
 * 所以把「当前存哪个项目」收进一个对象里，切换与删除都只调 `setKey`，
 * 它自己保证「先补旧的一笔、再挂新的」。停摆这件事从此只有一个入口能造成。
 */
import { attachAutosave, type AutosaveHandle, type DocBackend, type SaveStatus } from '../canvas/persistence';
import { clearDraft, preserveDraft, readDraft } from '../canvas/recovery';
import { docKeyFor, logKeyFor } from '../canvas/projects';
import type { CanvasStoreApi } from '../types/canvas';

export interface DocAutosaveOptions {
  /** 改动停下多久才落盘，透传给 attachAutosave。 */
  delay?: number;
  onStatus?: (status: SaveStatus) => void;
}

export interface DocAutosave {
  /** 现在盯的是哪个项目；还没有目标时为 null。 */
  readonly key: string | null;
  /**
   * 换一个要保存的项目。
   *
   * 同一个 id 再设一次是空操作 —— 元素数变化、项目改名都会让 App 重渲染，
   * 每次都 detach/attach 一遍会把挂着的那一笔写两遍。
   */
  setKey(id: string): void;
  /** 立刻把挂着的改动落盘（换项目、卸页面前用），之后继续盯着。 */
  flush(): Promise<boolean>;
  /** 页面即将隐藏，不能假设 IndexedDB 一定来得及提交。 */
  preserve(): void;
  /** 落盘并停止。卸载时调。 */
  stop(): void;
}

export function createDocAutosave(
  store: CanvasStoreApi,
  backend: DocBackend,
  options: DocAutosaveOptions = {},
): DocAutosave {
  let detach: AutosaveHandle | null = null;
  let currentKey: string | null = null;
  let status: SaveStatus = 'idle';

  function attach(id: string): void {
    currentKey = id;
    const report = (next: SaveStatus) => {
      status = next;
      if (next === 'saved') clearDraft(id, store.getDoc());
      if (next === 'error') preserveDraft(id, store.getDoc(), store.getLog());
      options.onStatus?.(next);
    };
    report(backend.volatile ? 'error' : 'idle');
    detach = attachAutosave(store, backend, {
      docKey: docKeyFor(id),
      logKey: logKeyFor(id),
      delay: options.delay,
      onStatus: report,
    });
    if (readDraft(id, store.getDoc())) void detach.flush(true);
  }

  function stop(): void {
    if (detach !== null) {
      // attachAutosave 的 stop 自己会把最后挂着的一笔补上。
      detach();
      detach = null;
    }
    currentKey = null;
  }

  return {
    get key(): string | null {
      return currentKey;
    },
    setKey(id: string): void {
      if (id === currentKey) return;
      stop();
      attach(id);
    },
    async flush(): Promise<boolean> {
      // 保存期间若又有改动，等最新版本也写完才允许切换项目。
      const handle = detach;
      if (!handle) return true;
      do {
        if (!await handle.flush()) return false;
      } while (handle === detach && status === 'saving');
      return true;
    },
    preserve(): void {
      if (currentKey === null || (status !== 'saving' && status !== 'error')) return;
      preserveDraft(currentKey, store.getDoc(), store.getLog());
      void detach?.flush();
    },
    stop,
  };
}
