import { describe, expect, it } from 'vitest';
import { createCanvasStore } from '../canvas/store';
import { copyPngToClipboard, importJson, pickJsonFile } from './file-ops';
import type { CanvasDoc, CanvasElement } from '../types/canvas';

/**
 * `importJson` 是全应用**唯一一处会一次性替换整张画布**的操作。
 *
 * 它没有浏览器 API 依赖（`pickJsonFile` 才有），所以能在 node 里直接测。
 * 这里的每条用例都在问同一个问题：「万一这份文件是坏的，用户的画布还在吗？」
 */

const STAMP = '2026-01-01T00:00:00.000Z';

function rect(id: string, x = 0, y = 0): CanvasElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 160,
    height: 60,
    rotation: 0,
    text: id,
    z: 0,
    style: {},
    meta: { createdAt: STAMP, updatedAt: STAMP },
  };
}

function docOf(elements: CanvasElement[], title = '导入的'): CanvasDoc {
  return {
    schemaVersion: 1,
    id: 'doc-import',
    title,
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: STAMP,
  };
}

function workingStore(): ReturnType<typeof createCanvasStore> {
  const store = createCanvasStore({ doc: docOf([rect('a'), rect('b')], '原来的') });
  return store;
}

describe('importJson · 导入一份画布', () => {
  it('导入成功：元素换成文件里的那些', () => {
    const store = workingStore();
    const result = importJson(store, JSON.stringify(docOf([rect('x'), rect('y'), rect('z')])));
    expect(result.ok).toBe(true);
    expect(store.listElements().map((el) => el.id)).toEqual(['x', 'y', 'z']);
  });

  it('导入是一条可撤销的改动 —— 后悔了能整份退回去', () => {
    const store = workingStore();
    importJson(store, JSON.stringify(docOf([rect('x')])));
    store.undo();
    expect(store.listElements().map((el) => el.id)).toEqual(['a', 'b']);
  });

  it('只是改画布，不改标题以外的元信息（标题跟着文件走）', () => {
    const store = workingStore();
    importJson(store, JSON.stringify(docOf([rect('x')], '别人的画布')));
    // 现在的实现用 applyPatch，patch 只动元素；标题不属于可撤销的范畴，保持不变。
    expect(store.getDoc().title).toBe('原来的');
  });

  it('文件里的 id 和现有的撞了：自动换一个，不报重复 ID', () => {
    const store = workingStore();
    const result = importJson(store, JSON.stringify(docOf([rect('a'), rect('b')])));
    expect(result.ok).toBe(true);
    const ids = store.listElements().map((el) => el.id);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(['a-i0', 'b-i1']);
  });

  it('撞 ID 重命名后，连线的 from/to 端点会同步改写成新 ID，不会断链', () => {
    const store = workingStore();
    const connector: CanvasElement = {
      id: 'c1',
      type: 'connector',
      from: { kind: 'element', elementId: 'a', anchor: 'right' },
      to: { kind: 'element', elementId: 'b', anchor: 'left' },
      routing: 'straight',
      label: '连线',
      z: 1,
      style: {},
      meta: { createdAt: STAMP, updatedAt: STAMP },
    };
    const result = importJson(store, JSON.stringify(docOf([rect('a'), rect('b'), connector])));
    expect(result.ok).toBe(true);
    const importedConn = store.listElements().find((el) => el.type === 'connector');
    expect(importedConn?.type).toBe('connector');
    if (importedConn?.type === 'connector') {
      expect(importedConn.from).toEqual({ kind: 'element', elementId: 'a-i0', anchor: 'right' });
      expect(importedConn.to).toEqual({ kind: 'element', elementId: 'b-i1', anchor: 'left' });
    }
  });

  it('不是 JSON：说清楚是格式问题，画布一个字节都不动', () => {
    const store = workingStore();
    const before = JSON.stringify(store.getDoc());
    const result = importJson(store, '这不是 JSON');
    expect(result.ok).toBe(false);
    expect(result.message).toContain('不是 JSON');
    expect(JSON.stringify(store.getDoc())).toBe(before);
  });

  it('JSON 对但不像画布：拒绝，画布不动', () => {
    const store = workingStore();
    const before = JSON.stringify(store.getDoc());
    const result = importJson(store, JSON.stringify({ hello: 'world' }));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(store.getDoc())).toBe(before);
  });

  it('版本号不对也算不像画布 —— 宁可拒绝，也不要把未知格式塞进画布', () => {
    const store = workingStore();
    const broken = { ...docOf([rect('x')]), schemaVersion: 99 };
    const result = importJson(store, JSON.stringify(broken));
    expect(result.ok).toBe(false);
    expect(store.listElements()).toHaveLength(2);
  });

  it('空画布不让导入 —— 那等于「一键清空」，不该由一个叫「导入」的按钮做', () => {
    const store = workingStore();
    const result = importJson(store, JSON.stringify(docOf([])));
    expect(result.ok).toBe(false);
    expect(result.message).toContain('空');
    expect(store.listElements()).toHaveLength(2);
  });

  it('导入之后操作日志里有一条，说明这是导入进来的', () => {
    const store = workingStore();
    importJson(store, JSON.stringify(docOf([rect('x')], '别人的画布')));
    const log = store.getLog();
    const last = log[log.length - 1];
    expect(last?.summary).toContain('导入');
    expect(last?.summary).toContain('别人的画布');
  });
});
describe('pickJsonFile · 点了取消也不能把 await 挂死', () => {
  /** 假 input：只实现 pickJsonFile 用到的那几样，够验「取消之后 settle 且摘掉节点」。 */
  function fakeHost() {
    const listeners = new Map<string, () => void>();
    const removed: string[] = [];
    const input = {
      type: '',
      accept: '',
      style: { display: '' },
      files: [] as unknown as FileList,
      onchange: null as null | (() => void),
      addEventListener(name: string, fn: () => void): void {
        listeners.set(name, fn);
      },
      remove(): void {
        removed.push('removed');
      },
      click(): void {
        // 真的对话框在这里弹出来；假的只需要「点了」这件事不炸。
      },
    };
    const appended: unknown[] = [];
    return {
      host: {
        createElement: () => input as unknown as HTMLInputElement,
        body: { appendChild: (node: HTMLInputElement) => appended.push(node) },
      },
      fireCancel: () => listeners.get('cancel')?.(),
      appended,
      removed,
    };
  }

  it('取消时 resolve(null)，并且把 input 从 body 上摘掉', async () => {
    const fake = fakeHost();
    const pending = pickJsonFile(fake.host);
    expect(fake.appended).toHaveLength(1);

    fake.fireCancel();

    await expect(pending).resolves.toBeNull();
    expect(fake.removed).toEqual(['removed']);
  });

  it('没选文件就关掉对话框（change 但 files 是空）也 resolve(null)', async () => {
    const fake = fakeHost();
    const pending = pickJsonFile(fake.host);
    const input = fake.appended[0] as unknown as { onchange: () => void };
    input.onchange();

    await expect(pending).resolves.toBeNull();
    expect(fake.removed).toEqual(['removed']);
  });
});

describe('copyPngToClipboard · 复制高清 PNG 到剪贴板', () => {
  it('优先直接把 Promise<Blob> 写入剪贴板（保留用户点击手势上下文）', async () => {
    const written: unknown[][] = [];
    const blob = new Blob(['png-bytes'], { type: 'image/png' });
    await copyPngToClipboard(docOf([rect('a')]), {
      render: async () => blob,
      makeItem: (mime, payload) => ({ mime, payload }),
      write: async (items) => {
        written.push(items);
      },
    });
    expect(written).toHaveLength(1);
    const first = written[0]?.[0] as { mime: string; payload: Promise<Blob> };
    expect(first.mime).toBe('image/png');
    await expect(first.payload).resolves.toBe(blob);
  });

  it('不支持 Promise 值的旧环境自动回落为先等 Blob 再写入', async () => {
    const blob = new Blob(['png-bytes'], { type: 'image/png' });
    let attempts = 0;
    let finalPayload: unknown = null;
    await copyPngToClipboard(docOf([rect('a')]), {
      render: async () => blob,
      makeItem: (mime, payload) => ({ mime, payload }),
      write: async (items) => {
        attempts += 1;
        const item = items[0] as { payload: unknown };
        if (attempts === 1) throw new Error('Promise not supported');
        finalPayload = item.payload;
      },
    });
    expect(attempts).toBe(2);
    expect(finalPayload).toBe(blob);
  });
});
