import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvasStore } from '../canvas/store';
import { createMemoryBackend } from '../canvas/persistence';
import { preserveDraft, readDraft } from '../canvas/recovery';
import { CURRENT_PROJECT_KEY, docKeyFor, loadProjectState } from '../canvas/projects';
import { createDocAutosave } from './doc-autosave';
import { createEmptyDoc, type CanvasDoc } from '../types/canvas';

const wait = (ms = 12): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 每次新建都换一个 doc id，避免两个 store 之间互相看不出来。 */
function storeOf(id: string) {
  return createCanvasStore({ doc: createEmptyDoc(id, 'x') });
}

function docAt(backend: ReturnType<typeof createMemoryBackend>, key: string): Promise<CanvasDoc | undefined> {
  return backend.read(key) as Promise<CanvasDoc | undefined>;
}

describe('doc-autosave · 换项目只是换 key，别把保存关掉', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('项目清单无法读取时打开上一次紧急副本，不把原清单覆盖成单个项目', async () => {
    const data = new Map([[CURRENT_PROJECT_KEY, 'p']]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    const backend = createMemoryBackend();
    const write = vi.spyOn(backend, 'write');
    vi.spyOn(backend, 'read').mockRejectedValueOnce(new Error('浏览器暂时禁止存储'));
    preserveDraft('p', createEmptyDoc('d', '未写入的草稿'), []);
    const state = await loadProjectState(backend, createEmptyDoc());
    expect(state.currentId).toBe('p');
    expect(state.doc.title).toBe('未写入的草稿');
    expect(backend.volatile).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it('旧版本写入完成时不能把较新的未落盘内容标记为已保存', async () => {
    const backend = createMemoryBackend();
    const store = storeOf('d');
    const onStatus = vi.fn();
    const hub = createDocAutosave(store, backend, { delay: 1000, onStatus });
    hub.setKey('p');
    let unlock!: () => void;
    const waiting = new Promise<void>(resolve => { unlock = resolve; });
    const write = backend.write;
    vi.spyOn(backend, 'write').mockImplementationOnce(async (k, v) => { await waiting; await write(k, v); });
    store.setDocTitle('第一版');
    const first = hub.flush();
    store.setDocTitle('第二版');
    const second = hub.flush();
    expect(onStatus).toHaveBeenLastCalledWith('saving');
    unlock();
    await Promise.all([first, second]);
    expect(onStatus.mock.calls.filter(([s]) => s === 'saved')).toHaveLength(1);
    expect((await docAt(backend, docKeyFor('p')))?.title).toBe('第二版');
    hub.stop();
  });

  it('写入失败保留恢复副本，重试成功才清除，旧草稿不会覆盖较新的数据库记录', async () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    });
    const backend = createMemoryBackend();
    const store = storeOf('doc');
    const onStatus = vi.fn();
    const hub = createDocAutosave(store, backend, { onStatus });
    hub.setKey('p');
    store.setDocTitle('新内容');
    vi.spyOn(backend, 'write').mockRejectedValueOnce(new Error('配额不足'));
    expect(await hub.flush()).toBe(false);
    expect(onStatus).toHaveBeenLastCalledWith('error');
    expect(readDraft('p')?.doc.title).toBe('新内容');
    expect(await hub.flush()).toBe(true);
    expect(onStatus).toHaveBeenLastCalledWith('saved');
    expect(readDraft('p')).toBeNull();
    preserveDraft('p', { ...store.getDoc(), updatedAt: '2000-01-01T00:00:00Z' }, []);
    expect(readDraft('p', store.getDoc())).toBeNull();
    hub.stop();
  });
  it('设了 key 之后改动会落到那个项目的 doc:<id>', async () => {
    const backend = createMemoryBackend();
    const store = storeOf('d1');
    const hub = createDocAutosave(store, backend, { delay: 0 });
    hub.setKey('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 0, y: 0, width: 10, height: 10 }]);
    await wait();
    const saved = await docAt(backend, docKeyFor('p1'));
    expect(saved?.elements).toHaveLength(1);
    hub.stop();
  });

  it('同一个 id 重复设是空操作：挂着的那一笔只写一次', async () => {
    const backend = createMemoryBackend();
    let writes = 0;
    const spy = {
      ...backend,
      write: (key: string, value: unknown) => {
        writes += 1;
        return backend.write(key, value);
      },
    };
    const store = storeOf('d2');
    const hub = createDocAutosave(store, spy, { delay: 0 });
    hub.setKey('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 0, y: 0, width: 10, height: 10 }]);
    hub.setKey('p1');
    hub.setKey('p1');
    await wait();
    // 文档 + 日志各一次；重复 setKey 不该再多写
    expect(writes).toBeLessThanOrEqual(2);
    hub.stop();
  });

  it('换到新 key 时先把旧项目挂着的一笔补上', async () => {
    const backend = createMemoryBackend();
    const store = storeOf('d3');
    const hub = createDocAutosave(store, backend, { delay: 50 });
    hub.setKey('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 0, y: 0, width: 10, height: 10 }]);
    // 立刻切走：50ms 的定时器还没到
    hub.setKey('p2');
    const old = await docAt(backend, docKeyFor('p1'));
    expect(old?.elements).toHaveLength(1);
    // 之后再改，只往新项目写
    store.createElements([{ type: 'shape', shape: 'rect', x: 20, y: 0, width: 10, height: 10 }]);
    await wait(80);
    const fresh = await docAt(backend, docKeyFor('p2'));
    expect(fresh?.elements).toHaveLength(2);
    expect((await docAt(backend, docKeyFor('p1')))?.elements).toHaveLength(1);
    hub.stop();
  });

  it('flush 之后继续盯着同一个项目，不会静默停摆', async () => {
    const backend = createMemoryBackend();
    const store = storeOf('d4');
    const hub = createDocAutosave(store, backend, { delay: 0 });
    hub.setKey('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 0, y: 0, width: 10, height: 10 }]);
    await wait();
    hub.flush();
    expect(hub.key).toBe('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 30, y: 0, width: 10, height: 10 }]);
    await wait();
    const saved = await docAt(backend, docKeyFor('p1'));
    expect(saved?.elements).toHaveLength(2);
    hub.stop();
  });

  it('stop 之后不再写，key 也清空', async () => {
    const backend = createMemoryBackend();
    const store = storeOf('d5');
    const hub = createDocAutosave(store, backend, { delay: 0 });
    hub.setKey('p1');
    store.createElements([{ type: 'shape', shape: 'rect', x: 0, y: 0, width: 10, height: 10 }]);
    await wait();
    hub.stop();
    expect(hub.key).toBeNull();
    store.createElements([{ type: 'shape', shape: 'rect', x: 40, y: 0, width: 10, height: 10 }]);
    await wait();
    expect((await docAt(backend, docKeyFor('p1')))?.elements).toHaveLength(1);
  });
});
