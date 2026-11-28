import { describe, expect, it } from 'vitest';
import { createCanvasStore } from './store';
import { joinRoom } from './room-join';
import type { CanvasDoc, CanvasPatch, ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, text = id): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x: 0,
    y: 0,
    width: 120,
    height: 60,
    rotation: 0,
    text,
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

function docWith(elements: ShapeElement[]): CanvasDoc {
  return {
    schemaVersion: 1,
    id: 'doc-1',
    title: '房间里的画布',
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: AT,
  };
}

function patchAdding(id: string, patchId = `remote-${id}`): CanvasPatch {
  return {
    id: patchId,
    ops: [{ kind: 'add', element: shape(id) }],
    source: 'user',
    summary: `远端加了 ${id}`,
    createdAt: AT,
  };
}

/** 一台假中继：快照 + 增量两套接口，行为和 `server/sync.mjs` 对齐。 */
function fakeRelay(options: { snapshot?: CanvasDoc | null } = {}) {
  const state = {
    snapshot: options.snapshot ?? null,
    messages: [] as Array<{ seq: number; from: string; patch: CanvasPatch }>,
    posts: [] as string[],
    snapshotPuts: 0,
    calls: [] as string[],
    pollCount: 0,
  };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    state.calls.push(`${method} ${url.pathname}${url.search}`);

    if (url.pathname.endsWith('/snapshot') && method === 'GET') {
      return state.snapshot === null
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ doc: state.snapshot }), { status: 200 });
    }
    if (url.pathname.endsWith('/snapshot') && method === 'PUT') {
      state.snapshotPuts += 1;
      return new Response('{}', { status: 200 });
    }
    if (method === 'POST') {
      state.posts.push(String(init?.body ?? ''));
      return new Response('{"seq":1}', { status: 200 });
    }
    state.pollCount += 1;
    return new Response(JSON.stringify({ seq: 0, messages: state.messages }), { status: 200 });
  }) as typeof fetch;

  return {
    state,
    fetchImpl,
    pushRemote(from: string, patch: CanvasPatch) {
      state.messages.push({ seq: state.messages.length + 1, from, patch });
    },
  };
}

describe('joinRoom · 空房间里也必须连上', () => {
  it('中继返回 204（房间是空的）时照样接上增量 —— 第一个进房间的人不能连不上', async () => {
    const relay = fakeRelay({ snapshot: null });
    const store = createCanvasStore();
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: relay.fetchImpl,
      intervalMs: 10_000,
      delayMs: 10,
    });

    await session.ready;
    expect(session.joined).toBe(true);

    store.createElements([{ type: 'shape', shape: 'rect', text: 'a', x: 0, y: 0 }], 'user');
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(relay.state.posts).toHaveLength(1);
    expect(relay.state.posts[0]).toContain('"from"');
    session.close();
  });

  it('空房间也会把本地画布发布成快照（否则第二个人进来看到的还是空的）', async () => {
    const relay = fakeRelay({ snapshot: null });
    const store = createCanvasStore();
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: relay.fetchImpl,
      intervalMs: 10_000,
      delayMs: 10,
    });
    await session.ready;
    store.createElements([{ type: 'shape', shape: 'rect', text: 'a', x: 0, y: 0 }], 'user');
    // 发布是防抖的（最小值 200ms），得等过这一档
    await new Promise((resolve) => setTimeout(resolve, 320));
    expect(relay.state.snapshotPuts).toBeGreaterThanOrEqual(1);
    session.close();
  });
});

describe('joinRoom · 房间里已经有图', () => {
  it('先整张换成本地画布，再按增量接', async () => {
    const relay = fakeRelay({ snapshot: docWith([shape('a'), shape('b')]) });
    const store = createCanvasStore();
    const seen: number[] = [];
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: relay.fetchImpl,
      intervalMs: 10_000,
      delayMs: 10,
      onSnapshot: (doc) => seen.push(doc.elements.length),
    });
    await session.ready;
    expect(store.listElements().map((el) => el.id).sort()).toEqual(['a', 'b']);
    expect(seen).toEqual([2]);
    expect(session.joined).toBe(true);
    // 换快照进日志，但不进撤销栈 —— 按撤销不该把别人的图撤掉
    expect(store.getLog().length).toBeGreaterThan(0);
    expect(store.getHistory()).toHaveLength(0);
    session.close();
  });

  it('收到别人的 patch 会画进自己的画布', async () => {
    const relay = fakeRelay({ snapshot: null });
    const store = createCanvasStore();
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: relay.fetchImpl,
      intervalMs: 20,
      delayMs: 10,
    });
    await session.ready;
    relay.pushRemote('other', patchAdding('z'));
    // 轮询间隔有 120ms 下限，得等过一个来回
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(store.listElements().map((el) => el.id)).toContain('z');
    session.close();
  });
});

describe('joinRoom · 坏了也不能让画布打不开', () => {
  it('快照接口 500 时照常连增量，并把错误报出来', async () => {
    const failing = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/snapshot')) return new Response('boom', { status: 500 });
      if ((init?.method ?? 'GET') === 'POST') return new Response('{"seq":1}', { status: 200 });
      return new Response('{"seq":0,"messages":[]}', { status: 200 });
    }) as typeof fetch;
    const store = createCanvasStore();
    const errors: unknown[] = [];
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: failing,
      intervalMs: 10_000,
      delayMs: 10,
      onError: (error) => errors.push(error),
    });
    await session.ready;
    expect(errors).toHaveLength(1);
    expect(session.joined).toBe(true);
    session.close();
  });

  it('close() 之后不再轮询', async () => {
    const relay = fakeRelay({ snapshot: null });
    const store = createCanvasStore();
    const session = joinRoom({
      store,
      baseUrl: 'http://relay',
      room: 'demo',
      fetchImpl: relay.fetchImpl,
      intervalMs: 10,
      delayMs: 10,
    });
    await session.ready;
    await new Promise((resolve) => setTimeout(resolve, 30));
    session.close();
    const callsAtClose = relay.state.pollCount;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(relay.state.pollCount).toBe(callsAtClose);
  });

  it('引导还没走完就关掉也不会再连（unmount 早于快照返回）', async () => {
    // 用一个「闸门」卡住快照请求，模拟用户在快照回来之前就关掉了面板/页面
    const gate: { open?: () => void } = {};
    const pending = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/snapshot')) {
        await new Promise<void>((resolve) => {
          gate.open = resolve;
        });
        return new Response(null, { status: 204 });
      }
      return new Response('{"seq":0,"messages":[]}', { status: 200 });
    }) as typeof fetch;
    const store = createCanvasStore();
    const session = joinRoom({ store, baseUrl: 'http://relay', room: 'demo', fetchImpl: pending, intervalMs: 10_000 });
    session.close();
    gate.open?.();
    await session.ready;
    expect(session.joined).toBe(false);
  });
});