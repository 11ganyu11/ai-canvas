import { describe, expect, it } from 'vitest';
import { createCanvasStore } from '../canvas/store';
import type { CanvasDoc, ShapeElement } from '../types/canvas';
import { runCanvasAction } from './surface-action';

const AT = '2026-01-01T00:00:00.000Z';

function rect(id: string, x = 0): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y: 0,
    width: 100,
    height: 60,
    rotation: 0,
    text: id,
    z: 1,
    style: {},
    meta: { createdAt: AT, updatedAt: AT },
  };
}

function docOf(elements: ShapeElement[]): CanvasDoc {
  return {
    schemaVersion: 1,
    id: 'doc',
    title: 't',
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: AT,
  } as CanvasDoc;
}

describe('runCanvasAction · 卡片上的按钮不经过模型', () => {
  it('select：存在的选中，不存在的跳过并说一声', () => {
    const store = createCanvasStore({ doc: docOf([rect('a'), rect('b')]) });
    const outcome = runCanvasAction(store, { kind: 'canvas', command: 'select', ids: ['a', 'ghost'] });
    expect(store.getSelection()).toEqual(['a']);
    expect(outcome.changed).toBe(true);
    expect(outcome.message).toContain('选中了 1 个');
    expect(outcome.message).toContain('另外 1 个已经不在了');
  });

  it('select：全都删掉了就只解释，不假装选中', () => {
    const store = createCanvasStore({ doc: docOf([rect('a')]) });
    const outcome = runCanvasAction(store, { kind: 'canvas', command: 'select', ids: ['x'] });
    expect(outcome.changed).toBe(false);
    expect(outcome.message).toContain('已经不在了');
  });

  it('undo：有得撤就撤一步，没得撤就说没有', () => {
    const store = createCanvasStore({ doc: docOf([rect('a')]) });
    expect(runCanvasAction(store, { kind: 'canvas', command: 'undo' }).message).toContain('没有可撤销');

    store.updateElements([{ id: 'a', patch: { x: 40 } }], 'user');
    const outcome = runCanvasAction(store, { kind: 'canvas', command: 'undo' });
    expect(outcome.changed).toBe(true);
    expect(outcome.message).toBe('撤销了一步。');
    expect((store.getElement('a') as ShapeElement | null)?.x).toBe(0);
  });

  it('不是本地动作就当没发生（ask 由界面自己发）', () => {
    const store = createCanvasStore({ doc: docOf([]) });
    const outcome = runCanvasAction(store, { kind: 'ask', text: '帮我改一下' });
    expect(outcome).toEqual({ message: '', changed: false });
  });
});