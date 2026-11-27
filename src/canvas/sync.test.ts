import { describe, expect, it, vi } from 'vitest';
import { createCanvasStore } from './store';
import { createTabSync, isSyncPatchMessage, unknownIds, type SyncPort } from './sync';
import { createEmptyDoc, isGeometric, type CanvasDoc, type CanvasStoreApi } from '../types/canvas';

function docWith(title: string): CanvasDoc {
  return createEmptyDoc(`doc-${title}`, title);
}

/** 一对直接对接的内存通道：A 发出去的会同步落到 B 的 onmessage 上。 */
function makePair(): [SyncPort, SyncPort, { sentA: unknown[]; sentB: unknown[] }] {
  const sentA: unknown[] = [];
  const sentB: unknown[] = [];
  const a: SyncPort = {
    onmessage: null,
    postMessage(message) {
      sentA.push(message);
      b.onmessage?.({ data: message });
    },
    close() {
      this.onmessage = null;
    },
  };
  const b: SyncPort = {
    onmessage: null,
    postMessage(message) {
      sentB.push(message);
      a.onmessage?.({ data: message });
    },
    close() {
      this.onmessage = null;
    },
  };
  return [a, b, { sentA, sentB }];
}


function textAt(store: CanvasStoreApi, id: string): string {
  const element = store.getElement(id);
  return element !== undefined && isGeometric(element) ? element.text : '';
}

interface Harness {
  a: CanvasStoreApi;
  b: CanvasStoreApi;
  sentA: unknown[];
  sentB: unknown[];
  closeAll(): void;
}

function connect(): Harness {
  const a = createCanvasStore({ doc: docWith('a') });
  const b = createCanvasStore({ doc: docWith('b') });
  const [portA, portB, sent] = makePair();
  const syncA = createTabSync({ store: a, tabId: 'tab-a', port: portA });
  const syncB = createTabSync({ store: b, tabId: 'tab-b', port: portB });
  return {
    a,
    b,
    sentA: sent.sentA,
    sentB: sent.sentB,
    closeAll() {
      syncA.close();
      syncB.close();
    },
  };
}

describe('多标签页同步 · 一笔改动怎么过去', () => {
  it('A 建了元素，B 那边也出现了同一个元素', () => {
    const h = connect();
    h.a.createElements([{ type: 'shape', shape: 'rect', x: 10, y: 10, text: '开始' }], 'user');

    const inB = h.b.listElements();
    expect(inB).toHaveLength(1);
    const only = inB[0]!;
    expect(only.type).toBe('shape');
    expect(isGeometric(only) ? only.text : '').toBe('开始');
    expect(isGeometric(only) ? only.x : -1).toBe(10);
    h.closeAll();
  });

  it('A 改了元素，B 那边跟着变', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '原文' }], 'user');
    const id = h.b.listElements()[0]!.id;
    h.a.updateElements([{ id, patch: { text: '改过了' } }], 'user');

    expect(textAt(h.b, id)).toBe('改过了');
    h.closeAll();
  });

  it('A 删了元素，B 那边也没了', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '待删' }], 'user');
    const id = h.b.listElements()[0]!.id;
    h.a.deleteElements([id], 'user');

    expect(h.b.listElements()).toHaveLength(0);
    h.closeAll();
  });

  it('反方向也通：B 动手，A 能看到', () => {
    const h = connect();
    h.b.createElements([{ type: 'text', x: 5, y: 5, text: 'B 写的' }], 'user');

    expect(textAt(h.a, h.a.listElements()[0]!.id)).toBe('B 写的');
    h.closeAll();
  });

  it('所有改动都真的走了一遍通道', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '一' }], 'user');
    h.a.createElements([{ type: 'note', x: 50, y: 0, text: '二' }], 'user');

    expect(h.sentA).toHaveLength(2);
    h.closeAll();
  });
});

describe('多标签页同步 · 不会回声，也不会无限转发', () => {
  it('把消息原样发回给自己，不会重复应用', () => {
    const store = createCanvasStore({ doc: docWith('solo') });
    const delivered: unknown[] = [];
    // 一个「回声型」通道：收到什么就原样回抛一次。
    const port: SyncPort = {
      onmessage: null,
      postMessage(message) {
        delivered.push(message);
        port.onmessage?.({ data: message });
      },
      close() {
        this.onmessage = null;
      },
    };
    const sync = createTabSync({ store, tabId: 'tab-self', port });

    store.createElements([{ type: 'note', x: 0, y: 0, text: '自己' }], 'user');

    // 只发出去一次、也只应用了一次（它本来就是自己的改动）。
    expect(delivered).toHaveLength(1);
    expect(store.listElements()).toHaveLength(1);
    expect(store.getLog()).toHaveLength(1);
    sync.close();
  });

  it('B 收到 A 的改动之后，不会把它再广播出去（否则两个标签页互相转发到爆炸）', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '一' }], 'user');

    // B 一条都没发：它只是接受了 A 的改动。
    expect(h.sentB).toHaveLength(0);
    // 而且 B 的日志里只有 A 那一条，不是两条。
    expect(h.b.getLog()).toHaveLength(1);
    h.closeAll();
  });

  it('连续改五笔，B 的日志正好五条', () => {
    const h = connect();
    for (let i = 0; i < 5; i += 1) {
      h.a.createElements([{ type: 'note', x: i * 30, y: 0, text: `第 ${i} 张` }], 'user');
    }
    expect(h.b.listElements()).toHaveLength(5);
    expect(h.b.getLog()).toHaveLength(5);
    expect(h.sentB).toHaveLength(0);
    h.closeAll();
  });
});

describe('多标签页同步 · 别人的改动不进本机的撤销栈', () => {
  it('B 按撤销，撤的是自己那笔，不是 A 刚做的', () => {
    const h = connect();
    // B 先自己建一个，这样撤销栈里有东西可撤。
    h.b.createElements([{ type: 'note', x: 0, y: 0, text: 'B 自己' }], 'user');
    const own = h.b.listElements()[0]!.id;
    // A 再建一个，同步过来。
    h.a.createElements([{ type: 'note', x: 300, y: 0, text: 'A 做的' }], 'user');
    expect(h.b.listElements()).toHaveLength(2);

    h.b.undo();

    // 撤掉的是 B 自己那笔，A 那笔还在。
    expect(h.b.getElement(own)).toBeUndefined();
    expect(h.b.listElements()).toHaveLength(1);
    expect(textAt(h.b, h.b.listElements()[0]!.id)).toBe('A 做的');
    h.closeAll();
  });

  it('只收到别人的改动时，撤销栈是空的', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '别人的' }], 'user');

    expect(h.b.getHistory()).toHaveLength(0);
    expect(h.b.undo()).toBeNull();
    // 撤销不了，东西也还在。
    expect(h.b.listElements()).toHaveLength(1);
    h.closeAll();
  });

  it('别人的改动会进操作日志 —— 否则画布会「莫名其妙自己变了」', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '别人的' }], 'user');

    expect(h.b.getLog()).toHaveLength(1);
    h.closeAll();
  });
});

describe('多标签页同步 · 刚打开的新标签页', () => {
  it('不会把已经存在的历史日志重播一遍', () => {
    const store = createCanvasStore({ doc: docWith('old') });
    store.createElements([{ type: 'note', x: 0, y: 0, text: '刷新前就有的' }], 'user');
    expect(store.getLog()).toHaveLength(1);

    const sent: unknown[] = [];
    const port: SyncPort = {
      onmessage: null,
      postMessage(message) {
        sent.push(message);
      },
      close() {
        this.onmessage = null;
      },
    };
    const sync = createTabSync({ store, tabId: 'late', port });

    expect(sent).toHaveLength(0);
    // 只有之后的新改动才发。
    store.createElements([{ type: 'note', x: 100, y: 0, text: '之后' }], 'user');
    expect(sent).toHaveLength(1);
    sync.close();
  });

  it('关掉之后就听不到别人的改动了', () => {
    const h = connect();
    h.a.createElements([{ type: 'note', x: 0, y: 0, text: '一' }], 'user');
    expect(h.b.listElements()).toHaveLength(1);

    h.closeAll();
    h.a.createElements([{ type: 'note', x: 100, y: 0, text: '关了之后' }], 'user');

    expect(h.b.listElements()).toHaveLength(1);
  });
});

describe('多标签页同步 · 坏消息不该让画布不能用了', () => {
  const good = {
    type: 'patch' as const,
    from: 'other',
    patch: { id: 'patch-1', ops: [], summary: '', createdAt: '', source: 'user' as const },
  };

  it('认得出自己发出的消息', () => {
    expect(isSyncPatchMessage(good)).toBe(true);
  });

  it('一堆不像话的东西都会被挡在门外', () => {
    expect(isSyncPatchMessage(null)).toBe(false);
    expect(isSyncPatchMessage('patch')).toBe(false);
    expect(isSyncPatchMessage({})).toBe(false);
    expect(isSyncPatchMessage({ type: 'other', from: 'a', patch: good.patch })).toBe(false);
    expect(isSyncPatchMessage({ ...good, from: '' })).toBe(false);
    expect(isSyncPatchMessage({ ...good, patch: null })).toBe(false);
    expect(isSyncPatchMessage({ ...good, patch: { id: '', ops: [] } })).toBe(false);
    expect(isSyncPatchMessage({ ...good, patch: { id: 'x', ops: 'nope' } })).toBe(false);
  });

  it('对方发来一笔引用不存在元素的改动：安静丢掉，不报错也不污染日志', () => {
    const store = createCanvasStore({ doc: docWith('broken') });
    const errors: unknown[] = [];
    const port: SyncPort = {
      onmessage: null,
      postMessage() {
        /* 不需要发东西 */
      },
      close() {
        this.onmessage = null;
      },
    };
    const sync = createTabSync({ store, tabId: 'me', port, onError: (error) => errors.push(error) });

    port.onmessage?.({
      data: {
        type: 'patch',
        from: 'other',
        patch: {
          id: 'patch-999',
          ops: [
            {
              kind: 'update',
              before: { id: '不存在', type: 'note', x: 0, y: 0, width: 10, height: 10, rotation: 0, z: 0, text: '', style: {}, meta: {} },
              after: { id: '不存在', type: 'note', x: 0, y: 0, width: 10, height: 10, rotation: 0, z: 0, text: '', style: {}, meta: {} },
            },
          ],
          summary: '改了一个不存在的元素',
          createdAt: '2026-01-01T00:00:00.000Z',
          source: 'user',
        },
      },
    });

    // 元素级合并会把「改一个本地没有的元素」当成过期消息直接跳过 ——
    // 这在乱序到达时也会发生（对方先改后建），不该当成错误弹给人看，
    // 也不该在日志里留一条「同步了但什么都没变」。
    expect(errors).toHaveLength(0);
    expect(store.getLog()).toHaveLength(0);
    // 画布还在，而且还能接着改。
    expect(() =>
      store.createElements([{ type: 'note', x: 0, y: 0, text: '我还能用' }], 'user'),
    ).not.toThrow();
    expect(store.listElements()).toHaveLength(1);
    sync.close();
  });
});

describe('多标签页同步 · 环境不支持的时候', () => {
  it('没有 BroadcastChannel 就安静地什么都不做', () => {
    const previous = globalThis.BroadcastChannel;
    vi.stubGlobal('BroadcastChannel', undefined);
    try {
      const store = createCanvasStore({ doc: docWith('no-channel') });
      const sync = createTabSync({ store });
      expect(typeof sync.tabId).toBe('string');
      expect(() =>
        store.createElements([{ type: 'note', x: 0, y: 0, text: '照样能用' }], 'user'),
      ).not.toThrow();
      sync.close();
    } finally {
      vi.stubGlobal('BroadcastChannel', previous);
      vi.unstubAllGlobals();
    }
  });

  it('给的通道一说话就炸，也不会把画布带下水', () => {
    const store = createCanvasStore({ doc: docWith('bad-port') });
    const errors: unknown[] = [];
    const port: SyncPort = {
      onmessage: null,
      postMessage() {
        throw new Error('通道断了');
      },
      close() {
        this.onmessage = null;
      },
    };
    const sync = createTabSync({ store, port, onError: (error) => errors.push(error) });

    expect(() =>
      store.createElements([{ type: 'note', x: 0, y: 0, text: '本地先存下' }], 'user'),
    ).not.toThrow();
    expect(store.listElements()).toHaveLength(1);
    expect(errors).toHaveLength(1);
    sync.close();
  });
});

describe('unknownIds · 只给调试用', () => {
  it('挑出对方还没见过的那些', () => {
    const store = createCanvasStore({ doc: docWith('ids') });
    store.createElements([{ type: 'note', x: 0, y: 0, text: '一' }], 'user');
    store.createElements([{ type: 'note', x: 50, y: 0, text: '二' }], 'user');

    const known = new Set([store.getLog()[0]!.id]);
    expect(unknownIds(store, known)).toEqual([store.getLog()[1]!.id]);
  });
});