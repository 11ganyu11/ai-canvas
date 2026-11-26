import type { CanvasPatch, CanvasStoreApi } from '../types/canvas';

/** 同一个 origin 下所有标签页共用这个名字。改它等于「退出这个房间」。 */
export const SYNC_CHANNEL = 'ai-canvas.sync.v1';

/**
 * 同步消息。目前只有一种：一笔改动。
 *
 * 为什么发 patch 而不是发整份文档：patch 是画布层的「原子操作」，
 * 已经带好了谁改的、改了什么、为什么改（summary）。发整份文档的话，
 * 对方要么整屏重画（正选中的东西会跳），要么得自己 diff —— 而
 * diff 出来的东西必然比原来的 patch 少了署名和说明。
 */
export interface SyncPatchMessage {
  type: 'patch';
  /** 发送方标签页的 id。收到自己的消息直接丢掉。 */
  from: string;
  patch: CanvasPatch;
}

/**
 * 只描述我们用到的那几个成员，测试里可以塞一个假的进来。
 * 真实现是浏览器的 `BroadcastChannel`。
 */
export interface SyncPort {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface TabSyncOptions {
  store: CanvasStoreApi;
  /** 本标签页的身份，用来认出自己发的消息。默认随机生成。 */
  tabId?: string;
  channelName?: string;
  /** 注入通道（测试用）。不传就开一个真的 BroadcastChannel。 */
  port?: SyncPort;
  /** 收到别人的坏消息、或者通道本身出错时叫一次。默认静默 —— 同步失败不该让画布不能用。 */
  onError?: (error: unknown) => void;
}

export interface TabSync {
  tabId: string;
  close(): void;
}

export function isSyncPatchMessage(raw: unknown): raw is SyncPatchMessage {
  if (typeof raw !== 'object' || raw === null) return false;
  const message = raw as Partial<SyncPatchMessage>;
  if (message.type !== 'patch') return false;
  if (typeof message.from !== 'string' || message.from === '') return false;
  const patch = message.patch;
  if (typeof patch !== 'object' || patch === null) return false;
  return typeof patch.id === 'string' && patch.id !== '' && Array.isArray(patch.ops);
}

function randomId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 多标签页同步。
 *
 * 用 `BroadcastChannel` 而不是 WebSocket / CRDT，是刻意的：
 * 这门课要的是「多人同时改一张画布，谁改的都写得清楚」，不是分布式一致性。
 * BroadcastChannel 只在同一个浏览器、同一个 origin 的标签页之间广播 ——
 * 演示时开两个窗口就是两个人，零后端、零配置、零连接状态。
 *
 * **不做冲突合并**：后到的覆盖先到的。这是契约里早就定下的（第 5 条
 * 「并发以 store 调用顺序为准，不锁，后写赢」）。真做 CRDT 的话，
 * 元素级别的自动合并会让「谁改了什么」变得说不清，反而丢了这门课的重点。
 */
export function createTabSync(options: TabSyncOptions): TabSync {
  const tabId = options.tabId ?? randomId();
  const onError = options.onError ?? ((): void => undefined);

  let port: SyncPort | null = options.port ?? null;
  if (port === null) {
    if (typeof BroadcastChannel === 'undefined') {
      // 老浏览器 / 测试环境：什么也不做，画布照样能用。
      return { tabId, close: (): void => undefined };
    }
    port = new BroadcastChannel(options.channelName ?? SYNC_CHANNEL) as unknown as SyncPort;
  }

  /**
   * 已经处理过的 patch id。
   *
   * 两件事全靠它：①不把别人的改动再广播回去（否则两个标签页会无限
   * 互相转发，CPU 直接烧掉）；②一开始就把历史日志全部记为「已见过」——
   * 不然开新标签页的第一秒会把整份履历重新广播一遍。
   */
  const seen = new Set<string>();
  for (const patch of options.store.getLog()) seen.add(patch.id);

  /**
   * 用 onPatch 而不是 subscribe —— 这不是风格问题，是**时序问题**：
   * store 的写入顺序是 `setDoc`（内部 refresh，同步通知 subscribe）
   * → `appendLog`（这时才有 patch）。在 subscribe 的回调里读 getLog()
   * 拿到的是上一拍的日志，会漏掉每一笔。
   */
  const unsubscribe = options.store.onPatch((patch) => {
    if (seen.has(patch.id)) return;
    seen.add(patch.id);
    try {
      port.postMessage({ type: 'patch', from: tabId, patch } satisfies SyncPatchMessage);
    } catch (error) {
      onError(error);
    }
  });

  port.onmessage = (event) => {
    if (!isSyncPatchMessage(event.data)) return;
    const message = event.data;
    // 自己发的会原样回来，丢掉。
    if (message.from === tabId) return;
    if (seen.has(message.patch.id)) return;
    // ★ 必须在 apply 之前记上：applyRemotePatch 会同步触发 subscribe，
    //   那一拍里如果这个 id 还不在 seen 里，就会把它当成「本机的新改动」
    //   再广播出去 —— 回声。
    seen.add(message.patch.id);
    try {
      options.store.applyRemotePatch(message.patch);
    } catch (error) {
      // 对方删掉了本机还没有的元素之类的结构冲突，丢掉这一笔就好。
      // 同步坏一笔，总好过整个画布白屏。
      onError(error);
    }
  };

  return {
    tabId,
    close(): void {
      unsubscribe();
      port.onmessage = null;
      try {
        port.close();
      } catch {
        // 关不上就算了，本来也不该抛。
      }
    },
  };
}

/** 从快照里挑出「对方那边没有、我这边有」的补丁 id —— 只给测试和调试用。 */
export function unknownIds(store: CanvasStoreApi, knownIds: ReadonlySet<string>): string[] {
  return store
    .getLog()
    .map((patch) => patch.id)
    .filter((id) => !knownIds.has(id));
}