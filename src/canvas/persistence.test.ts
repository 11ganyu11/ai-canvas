import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CANVAS_DOC_KEY,
  attachAutosave,
  clearDoc,
  createIndexedDbBackend,
  createMemoryBackend,
  loadDoc,
  parseDoc,
  saveDoc,
  type DocBackend,
} from './persistence';
import {
  CANVAS_SCHEMA_VERSION,
  createEmptyDoc,
  isGeometric,
  type CanvasDoc,
  type CanvasElement,
  type ShapeElement,
} from '../types/canvas';
import { createCanvasStore } from './store';

const META = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(id: string, x = 0, y = 0): ShapeElement {
  return { id, type: 'shape', shape: 'rect', x, y, width: 160, height: 60, rotation: 0, text: id, z: 0, style: {}, meta: META };
}

function docWith(title: string, elements: CanvasElement[] = [shape('s1')]): CanvasDoc {
  return { ...createEmptyDoc('doc-p', title), elements, viewport: { x: 10, y: 20, zoom: 1.5 } };
}

/** 拿到第一个「有几何」的元素。测试里明知它是形状，只是 TS 不知道。 */
function firstGeom(doc: CanvasDoc): { x: number; width: number } {
  const el = doc.elements[0];
  if (el === undefined || !isGeometric(el)) throw new Error('第一个元素不是几何元素');
  return el;
}

/* ------------------------------------------------------------------ */

describe('parseDoc（存进去的东西可能被改坏，不能让它炸掉整个画布）', () => {
  it('合法文档原样放行', () => {
    const raw = docWith('我的画布');
    expect(parseDoc(raw)).toEqual(raw);
  });

  it('null / undefined / 数字 / 字符串 一律回退', () => {
    for (const bad of [null, undefined, 42, 'doc', true]) {
      expect(parseDoc(bad)).toBeNull();
    }
  });

  it('schemaVersion 不认识 → 回退（版本升级后旧数据要能安全丢掉）', () => {
    expect(parseDoc({ ...docWith('x'), schemaVersion: 999 })).toBeNull();
    expect(parseDoc({ ...docWith('x'), schemaVersion: undefined })).toBeNull();
  });

  it('elements 不是数组 → 回退', () => {
    expect(parseDoc({ ...docWith('x'), elements: 'nope' })).toBeNull();
  });

  it('元素缺 id → 回退', () => {
    expect(parseDoc({ ...docWith('x'), elements: [{ type: 'shape' }] })).toBeNull();
  });

  it('元素 type 不认识 → 回退', () => {
    // 除了 type 之外每个字段都合法 —— 否则可能因为别的字段先被判死，
    // 测试就变成「碰巧通过」，把 type 检查删掉它也不会红。
    const valid = shape('a');
    expect(parseDoc({ ...docWith('x'), elements: [{ ...valid, type: 'sticker' }] })).toBeNull();
  });

  it('两个元素同 id → 回退（store 的索引会打架）', () => {
    expect(parseDoc({ ...docWith('x'), elements: [shape('s1'), shape('s1', 10)] })).toBeNull();
  });

  it('坐标是 NaN / 字符串 → 回退', () => {
    expect(parseDoc({ ...docWith('x'), elements: [{ ...shape('s1'), x: Number.NaN }] })).toBeNull();
    expect(parseDoc({ ...docWith('x'), elements: [{ ...shape('s1'), width: '160' }] })).toBeNull();
  });

  it('viewport 缺了或是坏的 → 补一个默认的，不为了它丢掉整张画布', () => {
    const parsed = parseDoc({ ...docWith('x'), viewport: null });
    expect(parsed?.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    const parsed2 = parseDoc({ ...docWith('x'), viewport: { x: 1, y: 2, zoom: Number.NaN } });
    expect(parsed2?.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it('viewport.zoom 是 0 或负数 → 也是坏的（画布会变成一条线）', () => {
    expect(parseDoc({ ...docWith('x'), viewport: { x: 0, y: 0, zoom: 0 } })?.viewport.zoom).toBe(1);
    expect(parseDoc({ ...docWith('x'), viewport: { x: 0, y: 0, zoom: -2 } })?.viewport.zoom).toBe(1);
  });

  it('返回的是副本，改它不影响传进来的对象', () => {
    const raw = docWith('x');
    const parsed = parseDoc(raw)!;
    firstGeom(parsed).x = 999;
    expect(firstGeom(raw).x).toBe(0);
  });

  it('连线也是副本（它走的是另一条分支，别只测形状）', () => {
    const raw = docWith('x', [
      shape('s1'),
      {
        id: 'c1',
        type: 'connector',
        from: { kind: 'element', elementId: 's1', anchor: 'bottom' },
        to: { kind: 'point', x: 300, y: 400 },
        routing: 'orthogonal',
        label: '是',
        z: 1,
        style: {},
        meta: META,
      },
    ]);
    const parsed = parseDoc(raw)!;
    (parsed.elements[1] as { label: string }).label = '改过了';
    expect((raw.elements[1] as { label: string }).label).toBe('是');
  });

  it('连线缺 from/to、routing 不认识、label 不是字符串 → 都回退', () => {
    const base = { id: 'c1', type: 'connector', from: { kind: 'point', x: 0, y: 0 }, to: { kind: 'point', x: 1, y: 1 }, routing: 'straight', label: '', z: 1, style: {}, meta: META };
    expect(parseDoc({ ...docWith('x'), elements: [base] })).not.toBeNull();
    expect(parseDoc({ ...docWith('x'), elements: [{ ...base, to: undefined }] })).toBeNull();
    expect(parseDoc({ ...docWith('x'), elements: [{ ...base, routing: 'wavy' }] })).toBeNull();
    expect(parseDoc({ ...docWith('x'), elements: [{ ...base, label: 7 }] })).toBeNull();
  });
});

describe('saveDoc / loadDoc / clearDoc（对任意后端都成立）', () => {
  let backend: DocBackend;

  beforeEach(() => {
    backend = createMemoryBackend();
  });

  it('没存过 → 用兜底文档，并说明为什么', async () => {
    const fallback = docWith('示例画布');
    const result = await loadDoc(backend, fallback);
    expect(result.source).toBe('fallback');
    expect(result.doc).toEqual(fallback);
    expect(result.reason).toBeTruthy();
  });

  it('存了再读，一模一样', async () => {
    const doc = docWith('我的登录流程', [shape('s1', 120, 140), shape('s2', 120, 260)]);
    await saveDoc(backend, doc);
    const result = await loadDoc(backend, docWith('示例'));
    expect(result.source).toBe('stored');
    expect(result.doc).toEqual(doc);
  });

  it('读回来的是副本：改了它，下次读还是原样', async () => {
    const doc = docWith('x');
    await saveDoc(backend, doc);
    const first = await loadDoc(backend, docWith('fallback'));
    firstGeom(first.doc).x = 999;
    const second = await loadDoc(backend, docWith('fallback'));
    expect(firstGeom(second.doc).x).toBe(0);
  });

  it('改完原文档再存，覆盖掉旧的', async () => {
    await saveDoc(backend, docWith('第一版'));
    await saveDoc(backend, docWith('第二版'));
    expect((await loadDoc(backend, docWith('fallback'))).doc.title).toBe('第二版');
  });

  it('clearDoc 之后又回到兜底', async () => {
    await saveDoc(backend, docWith('x'));
    await clearDoc(backend);
    expect((await loadDoc(backend, docWith('示例'))).source).toBe('fallback');
  });

  it('存的是垃圾 → 回退，不是把垃圾塞进画布', async () => {
    await backend.write(CANVAS_DOC_KEY, { schemaVersion: CANVAS_SCHEMA_VERSION, elements: 'nope' });
    const result = await loadDoc(backend, docWith('示例'));
    expect(result.source).toBe('fallback');
    expect(result.reason).toMatch(/格式|损坏|不认识/u);
  });

  it('saveDoc 拒绝往库里写坏数据（宁可不存，也不能让下次启动读出来是白屏）', async () => {
    const store = createMemoryBackend();
    const broken = { ...docWith('坏的'), schemaVersion: 999 };
    await saveDoc(store, broken as unknown as CanvasDoc);
    expect(await store.read(CANVAS_DOC_KEY)).toBeUndefined();
  });

  it('saveDoc 写进去的是校验过的那份，不是调用方给的引用', async () => {
    const store = createMemoryBackend();
    const doc = docWith('x');
    await saveDoc(store, doc);
    doc.title = '调用方后来改了标题';
    expect(((await store.read(CANVAS_DOC_KEY)) as CanvasDoc).title).toBe('x');
  });
});

describe('后端出错时不能把界面带走', () => {
  function brokenBackend(): DocBackend {
    return {
      read: () => Promise.reject(new Error('IndexedDB 被隐私模式禁掉了')),
      write: () => Promise.reject(new Error('配额满了')),
      remove: () => Promise.reject(new Error('关掉了')),
    };
  }

  it('读不了 → 用兜底文档继续跑，不抛异常', async () => {
    const fallback = docWith('示例');
    const result = await loadDoc(brokenBackend(), fallback);
    expect(result.source).toBe('fallback');
    expect(result.reason).toMatch(/IndexedDB/u);
  });

  it('写不了 → saveDoc 静默失败（调用方是自动保存，不该炸界面）', async () => {
    await expect(saveDoc(brokenBackend(), docWith('x'))).resolves.toBeUndefined();
  });

  it('删不了 → clearDoc 也静默失败', async () => {
    await expect(clearDoc(brokenBackend())).resolves.toBeUndefined();
  });
});

describe('createIndexedDbBackend（真的读写一次 IndexedDB）', () => {
  let backend: DocBackend;

  beforeEach(() => {
    backend = createIndexedDbBackend({ factory: new IDBFactory(), name: `test-${Math.random()}` });
  });

  it('没写过 → 读出来是 undefined', async () => {
    expect(await backend.read(CANVAS_DOC_KEY)).toBeUndefined();
  });

  it('写进去能读出来', async () => {
    await backend.write('some-key', { hello: '世界', n: 1 });
    expect(await backend.read('some-key')).toEqual({ hello: '世界', n: 1 });
  });

  it('存进去的是深拷贝：以后改原对象不影响已存的', async () => {
    const value = { list: [1, 2, 3] };
    await backend.write('some-key', value);
    value.list.push(4);
    expect(await backend.read('some-key')).toEqual({ list: [1, 2, 3] });
  });

  it('remove 之后就没了（不是删成了 undefined 字段）', async () => {
    await backend.write('some-key', 'v');
    await backend.remove('some-key');
    expect(await backend.read('some-key')).toBeUndefined();
  });

  it('跟 saveDoc / loadDoc 接得上：刷新一次画布还在', async () => {
    const doc = docWith('刷新后还要在', [shape('s1', 120, 140), shape('s2', 320, 140)]);
    await saveDoc(backend, doc);
    const result = await loadDoc(backend, docWith('示例'));
    expect(result.source).toBe('stored');
    expect(result.doc.title).toBe('刷新后还要在');
    expect(result.doc.elements.map((el) => el.id)).toEqual(['s1', 's2']);
    expect(result.doc.viewport).toEqual({ x: 10, y: 20, zoom: 1.5 });
  });
});

describe('attachAutosave（改了就往库里落，但不该每动一下都写一次）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(delay = 300) {
    const backend = createMemoryBackend();
    const store = createCanvasStore({ doc: docWith('初始', [shape('s1')]) });
    const stop = attachAutosave(store, backend, { delay });
    return { backend, store, stop };
  }

  async function flush(ms = 400): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
  }

  it('改一下就落盘', async () => {
    const { backend, store } = setup();
    store.createElements([{ type: 'note', ref: 'n1', text: '便签' }], 'user');
    await flush();
    const stored = (await loadDoc(backend, docWith('fallback'))).doc;
    expect(stored.elements).toHaveLength(2);
  });

  it('连着改三次只落盘一次，且落的是最后一次的样子', async () => {
    const { backend, store } = setup();
    const spy = vi.spyOn(backend, 'write');
    store.createElements([{ type: 'note', ref: 'n1' }], 'user');
    store.createElements([{ type: 'note', ref: 'n2' }], 'user');
    store.createElements([{ type: 'note', ref: 'n3' }], 'user');
    expect(spy).not.toHaveBeenCalled(); // 防抖还没到点
    await flush();
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await loadDoc(backend, docWith('fallback'))).doc.elements).toHaveLength(4);
  });

  it('拖拽落一次、撤销也落一次（各算一次改动）', async () => {
    const { backend, store } = setup();
    store.updateElements([{ id: 's1', patch: { x: 500 } }], 'user');
    await flush();
    store.undo();
    await flush();
    const stored = (await loadDoc(backend, docWith('fallback'))).doc;
    expect(stored.elements[0]).toMatchObject({ id: 's1', x: 0 });
  });

  it('stop() 之后不再落盘', async () => {
    const { backend, store, stop } = setup();
    stop();
    const spy = vi.spyOn(backend, 'write');
    store.createElements([{ type: 'note', ref: 'n1' }], 'user');
    await flush();
    expect(spy).not.toHaveBeenCalled();
  });

  it('stop() 之前挂着的改动仍会落地（不是白改）', async () => {
    const { backend, store, stop } = setup();
    store.createElements([{ type: 'note', ref: 'n1' }], 'user');
    stop();
    await flush();
    expect((await loadDoc(backend, docWith('fallback'))).doc.elements).toHaveLength(2);
  });

  it('落盘失败不炸界面，也不停掉后续的保存', async () => {
    const backend = createMemoryBackend();
    const store = createCanvasStore({ doc: docWith('初始', [shape('s1')]) });
    const write = vi.spyOn(backend, 'write').mockRejectedValueOnce(new Error('配额满了'));
    const stop = attachAutosave(store, backend, { delay: 300 });

    store.createElements([{ type: 'note', ref: 'n1' }], 'user');
    await flush(); // 这一次会失败
    store.createElements([{ type: 'note', ref: 'n2' }], 'user');
    await flush(); // 这一次要能成功

    // 两次都试了 —— 第一次失败没有让它从此放弃自动保存
    expect(write).toHaveBeenCalledTimes(2);
    expect((await loadDoc(backend, docWith('fallback'))).doc.elements).toHaveLength(3);
    stop();
  });

  it('选中元素不落盘（选中态不是画布内容，不进库）', async () => {
    const { backend, store } = setup();
    const spy = vi.spyOn(backend, 'write');
    store.setSelection(['s1']);
    await flush();
    expect(spy).not.toHaveBeenCalled();
  });
});
