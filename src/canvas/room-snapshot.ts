import { parseDoc } from './persistence';
import type { CanvasDoc, CanvasElement, CanvasPatch, CanvasStoreApi } from '../types/canvas';

/**
 * 房间快照：进房间先拿整张图，再靠中继接后续的增量。
 *
 * 为什么要分两步（而不是让中继把历史 patch 全留着）：中继必须是无状态的 ——
 * 它认不认得画布、能不能扛住重启，都不该影响「新来的人能不能看到整张图」。
 * 所以快照单独存一份（`server/snapshot-store.mjs`，生产用 Redis），
 * 中继只负责转发**这之后**的改动。
 *
 * 客户端这边的责任有三个：
 * 1. 进房间时 `GET /rooms/:room/snapshot`，拿到了就**整张换掉**（一次进日志、不进撤销栈）；
 * 2. 之后每有一批改动，**防抖**地把合并后的整张图 `PUT` 回去；
 * 3. 出问题时**不打断画布** —— 快照是「锦上添花」，拿不到就照常画，只是没有历史。
 */

export const DEFAULT_PUBLISH_DELAY = 1200;

export interface SnapshotOptions {
  baseUrl: string;
  room: string;
  fetchImpl?: typeof fetch;
}

export function snapshotUrl(baseUrl: string, room: string): string {
  return `${baseUrl.replace(/\/$/u, '')}/rooms/${encodeURIComponent(room)}/snapshot`;
}

/**
 * 取一份快照。**没有快照返回 `null`**（这是正常情况：第一个进房间的人就是这条路的开头），
 * 拿到的数据不认识也返回 `null` —— 一份坏快照不该让人打不开画布。
 */
export async function fetchRoomSnapshot(options: SnapshotOptions): Promise<CanvasDoc | null> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(snapshotUrl(options.baseUrl, options.room), { method: 'GET' });
  if (response.status === 204) return null;
  if (!response.ok) throw new Error(`快照接口返回 ${response.status}`);
  const body = (await response.json()) as { doc?: unknown };
  return parseDoc(body.doc);
}

/** 把整张图推回快照接口。失败不抛 —— 调用方是自动保存，抛出去只会变成没人接的 rejection。 */
export async function publishRoomSnapshot(
  options: SnapshotOptions & { doc: CanvasDoc },
): Promise<boolean> {
  const doFetch = options.fetchImpl ?? fetch;
  try {
    const response = await doFetch(snapshotUrl(options.baseUrl, options.room), {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ doc: options.doc }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * 「整张换掉」这件事包成一条可追溯的 patch。
 *
 * 为什么是 patch 而不是直接改 doc：日志面板、气泡问号、`summarize_history`
 * 都靠 patch 说话；如果换快照是「悄悄地改」，用户看到画布突然变了却查不到原因。
 * 但它**不进撤销栈**（`applyRemotePatch`）—— 按一次撤销不该把别人房间里的图撤掉。
 */
export function snapshotPatch(current: readonly CanvasElement[], doc: CanvasDoc): CanvasPatch {
  const ops: CanvasPatch['ops'] = [];
  for (const element of current) ops.push({ kind: 'remove', element });
  for (const element of doc.elements) ops.push({ kind: 'add', element });
  return {
    id: `snapshot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ops,
    source: 'system',
    summary: `同步房间快照（${doc.elements.length} 个元素）`,
    createdAt: new Date().toISOString(),
  };
}

/** 把快照装进 store。快照和当前画布一模一样时返回 `null`（不写空记录）。 */
export function adoptSnapshot(store: CanvasStoreApi, doc: CanvasDoc): CanvasPatch | null {
  const current = store.listElements();
  if (current.length === doc.elements.length && sameElements(current, doc.elements)) return null;
  const patch = snapshotPatch(current, doc);
  store.applyRemotePatch(patch, { force: true });
  return patch;
}

function sameElements(a: readonly CanvasElement[], b: readonly CanvasElement[]): boolean {
  const map = new Map(b.map((element) => [element.id, element]));
  for (const element of a) {
    const other = map.get(element.id);
    if (other === undefined) return false;
    if (JSON.stringify(other) !== JSON.stringify(element)) return false;
  }
  return true;
}

export interface SnapshotPublisherOptions extends SnapshotOptions {
  store: CanvasStoreApi;
  delayMs?: number;
  onError?: (error: unknown) => void;
  /** 发布成功后的通知（界面可以显示「已同步到房间」）。 */
  onPublished?: (at: string) => void;
}

export interface SnapshotPublisher {
  /** 立刻发一次（关页面、调试、测试用）。 */
  flush(): Promise<boolean>;
  close(): void;
}

/**
 * 防抖发布：拖一次滑块会连着产生十几条 patch，但快照只需要最后那一次。
 * **防抖不是节流** —— 节流会把中间状态也写进 Redis，纯属浪费且让「最新」变模糊。
 */
export function attachSnapshotPublisher(options: SnapshotPublisherOptions): SnapshotPublisher {
  const delay = Math.max(200, options.delayMs ?? DEFAULT_PUBLISH_DELAY);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let inflight = false;
  let dirty = false;

  const flush = async (): Promise<boolean> => {
    if (closed) return false;
    if (inflight) {
      // 上一把还没回来：标个脏，回来之后再补一次，别把最新的改动丢了
      dirty = true;
      return false;
    }
    inflight = true;
    dirty = false;
    const ok = await publishRoomSnapshot({
      baseUrl: options.baseUrl,
      room: options.room,
      doc: options.store.getDoc(),
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
    inflight = false;
    if (ok) options.onPublished?.(new Date().toISOString());
    else options.onError?.(new Error('快照发布失败'));
    if (dirty && !closed) {
      dirty = false;
      await flush();
    }
    return ok;
  };

  const unsubscribe = options.store.onPatch(() => {
    if (closed) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, delay);
  });

  return {
    flush,
    close() {
      closed = true;
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}