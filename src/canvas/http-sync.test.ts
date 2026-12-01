import { describe, expect, it, vi } from 'vitest';
import { createHttpSync, roomFromSearch, syncUrlFromSearch, type SyncMessage } from './http-sync';
import { createCanvasStore } from './store';
import type { CanvasPatch } from '../types/canvas';

/** 一台假中继：记下 POST，按 since 吐消息。 */
function fakeRelay() {
  const messages: SyncMessage[] = [];
  let seq = 0;
  const posts: Array<{ from: string; patch: CanvasPatch }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { from: string; patch: CanvasPatch };
      posts.push(body);
      seq += 1;
      messages.push({ seq, from: body.from, patch: body.patch });
      return new Response(JSON.stringify({ seq }), { status: 200 });
    }
    const since = Number(new URL(url).searchParams.get('since') ?? '0');
    return new Response(JSON.stringify({ seq, messages: messages.filter((m) => m.seq > since) }), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, posts, pushRemote: (from: string, patch: CanvasPatch) => {
    seq += 1;
    messages.push({ seq, from, patch });
  } };
}

const patchOf = (id: string): CanvasPatch => ({
  id,
  ops: [{ kind: 'add', element: {
    id: `el-${id}`,
    type: 'shape',
    shape: 'rect',
    text: '节点',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    rotation: 0,
    z: 1,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  } }],
  source: 'user',
  summary: `远端加了一个 ${id}`,
  createdAt: '2026-01-01T00:00:00.000Z',
});

describe('createHttpSync · 跨机器同步', () => {
  it('本地改动会发到中继', async () => {
    const relay = fakeRelay();
    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl: relay.fetchImpl, intervalMs: 10_000 });
    store.createElements([{ type: 'shape', shape: 'rect', text: 'a', x: 0, y: 0 }], 'user');
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relay.posts.length).toBe(1);
    expect(relay.posts[0]!.from).toBe('me');
    sync.close();
  });

  it('收到别人的 patch 会画进自己的画布，而且不进撤销栈', async () => {
    const relay = fakeRelay();
    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl: relay.fetchImpl, intervalMs: 10_000 });
    relay.pushRemote('other', patchOf('p1'));
    await sync.poll();
    expect(store.listElements()).toHaveLength(1);
    expect(store.getHistory()).toHaveLength(0);
    expect(store.getLog().map((p) => p.id)).toContain('p1');
    sync.close();
  });

  it('自己发出去的不回流（同一个 tab 回声过滤）', async () => {
    const relay = fakeRelay();
    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl: relay.fetchImpl, intervalMs: 10_000 });
    store.createElements([{ type: 'shape', shape: 'rect', text: 'a', x: 0, y: 0 }], 'user');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const before = store.listElements().length;
    await sync.poll();
    expect(store.listElements()).toHaveLength(before);
    sync.close();
  });

  it('同一条 patch 收到两次只应用一次', async () => {
    const relay = fakeRelay();
    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl: relay.fetchImpl, intervalMs: 10_000 });
    relay.pushRemote('other', patchOf('p1'));
    await sync.poll();
    await sync.poll();
    expect(store.listElements()).toHaveLength(1);
    sync.close();
  });

  it('中继挂了不抛，只记一次 offline', async () => {
    const store = createCanvasStore();
    const onError = vi.fn();
    const onStatus = vi.fn();
    const failing = (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch;
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', fetchImpl: failing, intervalMs: 10_000, onError, onStatus });
    await sync.poll();
    expect(onError).toHaveBeenCalled();
    expect(onStatus).toHaveBeenLastCalledWith('offline');
    sync.close();
  });

  it('close 之后不再发也不再收', async () => {
    const relay = fakeRelay();
    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl: relay.fetchImpl, intervalMs: 10_000 });
    sync.close();
    store.createElements([{ type: 'shape', shape: 'rect', text: 'a', x: 0, y: 0 }], 'user');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(relay.posts).toHaveLength(0);
  });
});

describe('从地址栏读同步配置', () => {
  it('room 参数只认字母数字下划线短横线', () => {
    expect(roomFromSearch('?room=demo')).toBe('demo');
    expect(roomFromSearch('?room=  ')).toBeNull();
    expect(roomFromSearch('?room=a b')).toBeNull();
    expect(roomFromSearch('')).toBeNull();
  });

  it('sync 地址不给就用默认端口', () => {
    expect(syncUrlFromSearch('')).toBe('http://localhost:5175');
    expect(syncUrlFromSearch('?sync=http://10.0.0.2:6000')).toBe('http://10.0.0.2:6000');
  });
});
describe('中继重启 · seq 归零之后要能重新拉', () => {
  it('看到比自己还小的 seq 就从头拉一遍，不会永远空转', async () => {
    // 第一版中继：房间里已经堆到 seq=5，客户端拉到 5 之后就没再动。
    let seq = 5;
    let reset = false;
    const messages: SyncMessage[] = [];
    const fetchImpl = (async (input: string | URL | Request) => {
      const since = Number(new URL(String(input)).searchParams.get('since') ?? '0');
      if (!reset) return new Response(JSON.stringify({ seq, messages: [] }), { status: 200 });
      // 重启之后：seq 从头数，房间里还有一条 seq=1 的改动。
      return new Response(JSON.stringify({ seq: 1, messages: messages.filter((m) => m.seq > since) }), { status: 200 });
    }) as unknown as typeof fetch;

    const store = createCanvasStore();
    const sync = createHttpSync({ store, baseUrl: 'http://x', room: 'r', tabId: 'me', fetchImpl, intervalMs: 10_000 });

    await sync.poll();
    expect(store.listElements()).toHaveLength(0);

    reset = true;
    messages.push({ seq: 1, from: 'other', patch: patchOf('after-restart') });
    await sync.poll();

    expect(store.listElements()).toHaveLength(1);
    expect(store.getLog().map((p) => p.id)).toContain('after-restart');
    sync.close();
  });
});
