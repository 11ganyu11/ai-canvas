import { createHttpSync, type HttpSync } from './http-sync';
import {
  adoptSnapshot,
  attachSnapshotPublisher,
  fetchRoomSnapshot,
  type SnapshotPublisher,
} from './room-snapshot';
import type { CanvasDoc, CanvasPatch, CanvasStoreApi } from '../types/canvas';

/**
 * 「进房间」这件事本身：先拿快照，再接增量，顺手负责把本地改动推回快照。
 *
 * 为什么从 `App.tsx` 里搬出来：这里有一条**很容易写错、写错了还不报错**的分支 ——
 * 空房间里没有快照（中继返回 204），而「没有快照」是**正常**的（第一个进房间的人
 * 就是这条路的开头）。第一版把 `snapshot === null` 当成「不加入」，直接 return，
 * 结果第一个进房间的人既不接增量、也不发布快照 —— 房间永远是空的，第二个人进来
 * 看到的还是一张空图。这类死在「空数据」上的分支只有写测试才抓得住。
 *
 * 所以顺序是硬性的：
 *   1. `GET /rooms/:room/snapshot` —— 有就整张换掉（进日志、不进撤销栈）；
 *   2. **不管有没有**，都接上增量轮询和快照发布；
 *   3. 拿快照失败（网络、坏数据）也只当「没有」，画布照常能画。
 */

export interface RoomJoinOptions {
  store: CanvasStoreApi;
  /** 中继地址，例如 `http://localhost:5175`。 */
  baseUrl: string;
  room: string;
  /** 轮询间隔（测试里调小）。 */
  intervalMs?: number;
  /** 快照发布的防抖间隔（测试里调小）。 */
  delayMs?: number;
  fetchImpl?: typeof fetch;
  onStatus?: (status: 'online' | 'offline') => void;
  /** 进房间时拿到了别人的快照（参数是那份 doc 和写进日志的 patch）。 */
  onSnapshot?: (doc: CanvasDoc, patch: CanvasPatch | null) => void;
  onPublished?: (at: string) => void;
  onError?: (error: unknown) => void;
}

export interface RoomSession {
  /** 引导走完（快照 + 接上增量）。`joined` 之前就 `close()` 的话这个 promise 也会正常结束。 */
  ready: Promise<void>;
  /** 增量轮询起来没有。测试和调试要看这一步。 */
  readonly joined: boolean;
  /** 立刻推一次快照（关页面前用）。没连上时返回 false。 */
  flush(): Promise<boolean>;
  close(): void;
}

export function joinRoom(options: RoomJoinOptions): RoomSession {
  const { store, baseUrl, room } = options;
  const fetchOption = options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl };
  let closed = false;
  let sync: HttpSync | null = null;
  let publisher: SnapshotPublisher | null = null;

  const ready = (async (): Promise<void> => {
    try {
      const snapshot = await fetchRoomSnapshot({ baseUrl, room, ...fetchOption });
      if (closed) return;
      // 空房间没有快照是正常的：千万不要因为「没有」就不加入，否则第一个人永远连不上。
      if (snapshot !== null) {
        const patch = adoptSnapshot(store, snapshot);
        options.onSnapshot?.(snapshot, patch);
      }
    } catch (error) {
      // 快照是锦上添花：拿不到就照常画，只是没有历史
      options.onError?.(error);
    }
    if (closed) return;

    sync = createHttpSync({
      store,
      baseUrl,
      room,
      ...(options.intervalMs === undefined ? {} : { intervalMs: options.intervalMs }),
      ...fetchOption,
      ...(options.onStatus === undefined ? {} : { onStatus: options.onStatus }),
      ...(options.onError === undefined ? {} : { onError: options.onError }),
    });
    publisher = attachSnapshotPublisher({
      store,
      baseUrl,
      room,
      ...(options.delayMs === undefined ? {} : { delayMs: options.delayMs }),
      ...fetchOption,
      ...(options.onPublished === undefined ? {} : { onPublished: options.onPublished }),
      ...(options.onError === undefined ? {} : { onError: options.onError }),
    });
  })();

  return {
    ready,
    get joined(): boolean {
      return sync !== null;
    },
    flush(): Promise<boolean> {
      return publisher === null ? Promise.resolve(false) : publisher.flush();
    },
    close(): void {
      closed = true;
      sync?.close();
      publisher?.close();
    },
  };
}