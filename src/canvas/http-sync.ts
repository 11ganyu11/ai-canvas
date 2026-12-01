import type { CanvasPatch, CanvasStoreApi } from '../types/canvas';

/**
 * 跨机器同步：走 HTTP 轮询，服务器是 `server/sync.mjs`。
 *
 * 为什么不用 WebSocket：那要把服务端的帧协议也照顾到，或者多装一个依赖；
 * 而「两个人一起画同一张图」对几百毫秒的延迟完全无感。**先做对，再做快。**
 *
 * 和 `sync.ts`（BroadcastChannel，同一个浏览器内的标签页）的分工：
 * 那个是**零配置**的默认路径（开两个窗口就能演示），这个是**要一台服务器**的
 * 跨机器路径。两者共用同一套「回声过滤 + 不污染撤销栈」的规矩。
 */

export interface SyncMessage {
  seq: number;
  from: string;
  patch: CanvasPatch;
}

export interface HttpSyncOptions {
  store: CanvasStoreApi;
  /** 中继地址，例如 `http://localhost:5175`。 */
  baseUrl: string;
  /** 房间名 —— 同一个房间名的人才互相看得到。 */
  room: string;
  /** 自己的身份，用来丢掉自己发出去的回声。 */
  tabId?: string;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
  onError?: (error: unknown) => void;
  onStatus?: (status: 'offline' | 'online') => void;
}

export interface HttpSync {
  tabId: string;
  room: string;
  close(): void;
  /** 立刻拉一次（调试和测试用）。 */
  poll(): Promise<void>;
}

const DEFAULT_INTERVAL = 700;

export function createHttpSync(options: HttpSyncOptions): HttpSync {
  const { store, baseUrl, room } = options;
  const tabId = options.tabId ?? `tab-${Math.random().toString(36).slice(2, 10)}`;
  const interval = Math.max(120, options.intervalMs ?? DEFAULT_INTERVAL);
  const doFetch = options.fetchImpl ?? fetch;
  const url = `${baseUrl.replace(/\/$/u, '')}/rooms/${encodeURIComponent(room)}`;

  /** 见过的 patch id —— 自己发的不回流，别人发过的也不重复应用。 */
  const seen = new Set<string>(store.getLog().map((patch) => patch.id));
  let since = 0;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStatus: 'offline' | 'online' | null = null;

  const report = (error: unknown): void => {
    options.onError?.(error);
    if (lastStatus !== 'offline') {
      lastStatus = 'offline';
      options.onStatus?.('offline');
    }
  };

  const online = (): void => {
    if (lastStatus !== 'online') {
      lastStatus = 'online';
      options.onStatus?.('online');
    }
  };

  async function pull(): Promise<void> {
    if (closed) return;
    try {
      const response = await doFetch(`${url}?since=${since}`, { method: 'GET' });
      if (!response.ok) throw new Error(`中继返回 ${response.status}`);
      const body = (await response.json()) as { seq?: number; messages?: SyncMessage[] };
      online();
      // 中继重启、房间被 TTL 清掉之后 seq 会从头数。客户端这边的 since 只增不减，
      // 从此每次都问「since=40 之后有什么」——永远没有。看到比自己还小的 seq，
      // 就认定对面重置过，从头再拉一遍。
      if (typeof body.seq === 'number' && body.seq < since) {
        since = 0;
        seen.clear();
        return pull();
      }
      for (const message of body.messages ?? []) {
        if (message.seq > since) since = message.seq;
        if (message.from === tabId) continue;
        if (seen.has(message.patch?.id)) continue;
        // 先记下再应用：applyRemotePatch 会同步通知 onPatch，
        // 反过来写会把自己的回声当成新改动再发一遍。
        seen.add(message.patch.id);
        try {
          store.applyRemotePatch(message.patch);
        } catch {
          // 一条坏 patch 不该让整个同步停下来
        }
      }
      if (typeof body.seq === 'number' && body.seq > since) since = body.seq;
    } catch (error) {
      report(error);
    }
  }

  async function push(patch: CanvasPatch): Promise<void> {
    if (closed) return;
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ from: tabId, patch }),
      });
      if (!response.ok) throw new Error(`中继返回 ${response.status}`);
      online();
    } catch (error) {
      report(error);
    }
  }

  const unsubscribe = store.onPatch((patch) => {
    if (seen.has(patch.id)) return;
    seen.add(patch.id);
    void push(patch);
  });

  function schedule(): void {
    if (closed) return;
    timer = setTimeout(() => {
      void pull().finally(schedule);
    }, interval);
  }

  void pull().finally(schedule);

  return {
    tabId,
    room,
    poll: pull,
    close() {
      closed = true;
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}

/** 从地址栏里读房间名：`?room=demo` 就是「我和打开同样链接的人在同一个房间」。 */
export function roomFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  const room = params.get('room');
  if (room === null) return null;
  const trimmed = room.trim();
  return /^[A-Za-z0-9_-]{1,64}$/u.test(trimmed) ? trimmed : null;
}

/** 中继地址：`?sync=http://host:5175`，不给就用默认的本机端口。 */
export function syncUrlFromSearch(search: string): string {
  const params = new URLSearchParams(search);
  const raw = params.get('sync');
  return raw === null || raw.trim() === '' ? 'http://localhost:5175' : raw.trim();
}