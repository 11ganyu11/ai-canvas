import { describe, expect, it, vi } from 'vitest';

import { createCanvasStore } from './store';
import {
  adoptSnapshot,
  attachSnapshotPublisher,
  fetchRoomSnapshot,
  publishRoomSnapshot,
  snapshotPatch,
  snapshotUrl,
} from './room-snapshot';
import { createEmptyDoc, type CanvasDoc, type ShapeElement } from '../types/canvas';

const meta = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(id: string, x: number, y: number, text = '形状'): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 160,
    height: 60,
    rotation: 0,
    text,
    z: 1,
    style: {},
    meta,
  };
}

function docWith(elements: ShapeElement[], title = '房间画布'): CanvasDoc {
  return {
    schemaVersion: 1,
    id: 'doc-room',
    title,
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function storeWith(elements: ShapeElement[]) {
  return createCanvasStore({ doc: docWith(elements) });
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function noContent() {
  return { ok: false, status: 204, json: async () => null } as unknown as Response;
}

describe('snapshotUrl', () => {
  it('拼出来的地址能被中继认出来', () => {
    expect(snapshotUrl('http://localhost:5175', 'demo')).toBe('http://localhost:5175/rooms/demo/snapshot');
  });

  it('末尾多余的斜杠不会拼出两个斜杠', () => {
    expect(snapshotUrl('http://localhost:5175/', 'demo')).toBe('http://localhost:5175/rooms/demo/snapshot');
  });

  it('房间名会被转义 —— 不能让它拼出别的路径', () => {
    expect(snapshotUrl('http://x', 'a b')).toBe('http://x/rooms/a%20b/snapshot');
  });
});

describe('fetchRoomSnapshot', () => {
  it('拿到一份合法快照就返回它', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ doc: docWith([shape('a', 10, 20)]), updatedAt: 'x' }));
    const doc = await fetchRoomSnapshot({ baseUrl: 'http://x', room: 'demo', fetchImpl: fetchImpl as never });
    expect(doc?.elements).toHaveLength(1);
    expect(doc?.elements[0]?.id).toBe('a');
  });

  it('房间里还没有快照时返回 null（204 是正常情况，不是错误）', async () => {
    const fetchImpl = vi.fn(async () => noContent());
    expect(await fetchRoomSnapshot({ baseUrl: 'http://x', room: 'demo', fetchImpl: fetchImpl as never })).toBeNull();
  });

  it('快照坏掉时也返回 null —— 一份坏数据不该让人打不开画布', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ doc: { id: 'x', elements: 'not-an-array' } }));
    expect(await fetchRoomSnapshot({ baseUrl: 'http://x', room: 'demo', fetchImpl: fetchImpl as never })).toBeNull();
  });

  it('接口报错时抛出，让调用方自己决定要不要提示', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'boom' }, 500));
    await expect(
      fetchRoomSnapshot({ baseUrl: 'http://x', room: 'demo', fetchImpl: fetchImpl as never }),
    ).rejects.toThrow(/500/);
  });
});

describe('publishRoomSnapshot', () => {
  it('把整张图 PUT 回房间', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return jsonResponse({ ok: true });
    });
    const ok = await publishRoomSnapshot({
      baseUrl: 'http://x',
      room: 'demo',
      doc: docWith([shape('a', 0, 0)]),
      fetchImpl: fetchImpl as never,
    });
    expect(ok).toBe(true);
    expect(calls[0]?.url).toBe('http://x/rooms/demo/snapshot');
    expect(calls[0]?.init.method).toBe('PUT');
    expect(JSON.parse(String(calls[0]?.init.body)).doc.elements).toHaveLength(1);
  });

  it('推送失败不抛异常 —— 自动保存抛出去只会变成没人接的 rejection', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('network down');
    });
    const ok = await publishRoomSnapshot({
      baseUrl: 'http://x',
      room: 'demo',
      doc: docWith([]),
      fetchImpl: fetchImpl as never,
    });
    expect(ok).toBe(false);
  });
});

describe('snapshotPatch / adoptSnapshot', () => {
  it('先把现有的删掉、再把快照里的加进去 —— 不然会留上一张图的残骸', () => {
    const patch = snapshotPatch([shape('old', 0, 0)], docWith([shape('new', 10, 10)]));
    expect(patch.ops.map((op) => op.kind)).toEqual(['remove', 'add']);
  });

  it('换快照进日志，但不进撤销栈（按撤销不该撤别人的图）', () => {
    const store = storeWith([shape('old', 0, 0)]);
    adoptSnapshot(store, docWith([shape('new', 10, 10)]));
    expect(store.listElements().map((el) => el.id)).toEqual(['new']);
    expect(store.getLog()).toHaveLength(1);
    expect(store.getHistory()).toHaveLength(0);
    expect(store.undo()).toBeNull();
  });

  it('快照和当前一模一样时什么都不做 —— 别在日志里刷一条空记录', () => {
    const store = storeWith([shape('a', 0, 0)]);
    const patch = adoptSnapshot(store, docWith([shape('a', 0, 0)]));
    expect(patch).toBeNull();
    expect(store.getLog()).toHaveLength(0);
  });

  it('空房间快照（0 个元素）会把画布清空 —— 这是「房间里还没有东西」的意思', () => {
    const store = storeWith([shape('old', 0, 0)]);
    adoptSnapshot(store, { ...createEmptyDoc('doc-room', '房间画布') });
    expect(store.listElements()).toHaveLength(0);
  });
});

describe('attachSnapshotPublisher', () => {
  it('连着改好几次只发一次，发的是最后那张图', async () => {
    vi.useFakeTimers();
    try {
      const store = storeWith([shape('a', 0, 0)]);
      const bodies: string[] = [];
      const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
        bodies.push(String(init.body));
        return jsonResponse({ ok: true });
      });
      const publisher = attachSnapshotPublisher({
        store,
        baseUrl: 'http://x',
        room: 'demo',
        delayMs: 500,
        fetchImpl: fetchImpl as never,
      });
      store.updateElements([{ id: 'a', patch: { x: 10 } }], 'user');
      store.updateElements([{ id: 'a', patch: { x: 20 } }], 'user');
      store.updateElements([{ id: 'a', patch: { x: 30 } }], 'user');
      expect(fetchImpl).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(600);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(JSON.parse(bodies[0] as string).doc.elements[0].x).toBe(30);
      publisher.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('没有改动就不发', async () => {
    vi.useFakeTimers();
    try {
      const store = storeWith([shape('a', 0, 0)]);
      const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
      const publisher = attachSnapshotPublisher({
        store,
        baseUrl: 'http://x',
        room: 'demo',
        delayMs: 300,
        fetchImpl: fetchImpl as never,
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchImpl).not.toHaveBeenCalled();
      publisher.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('close 之后再也不发', async () => {
    vi.useFakeTimers();
    try {
      const store = storeWith([shape('a', 0, 0)]);
      const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
      const publisher = attachSnapshotPublisher({
        store,
        baseUrl: 'http://x',
        room: 'demo',
        delayMs: 300,
        fetchImpl: fetchImpl as never,
      });
      publisher.close();
      store.updateElements([{ id: 'a', patch: { x: 5 } }], 'user');
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('flush 可以立刻发一次（关页面前用）', async () => {
    const store = storeWith([shape('a', 0, 0)]);
    const fetchImpl = vi.fn(async () => jsonResponse({ ok: true }));
    const published: string[] = [];
    const publisher = attachSnapshotPublisher({
      store,
      baseUrl: 'http://x',
      room: 'demo',
      fetchImpl: fetchImpl as never,
      onPublished: (at) => published.push(at),
    });
    expect(await publisher.flush()).toBe(true);
    expect(published).toHaveLength(1);
    publisher.close();
  });
});