import { describe, expect, it } from 'vitest';

import { elementStamp, resolveRemoteOps } from './conflict';
import type { CanvasElement, PatchOp, ShapeElement } from '../types/canvas';

function shape(id: string, x: number, updatedAt: string): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y: 0,
    width: 100,
    height: 60,
    rotation: 0,
    z: 1,
    text: '',
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt },
  };
}

const update = (el: CanvasElement): PatchOp => ({ kind: 'update', before: el, after: el });
const remove = (el: CanvasElement): PatchOp => ({ kind: 'remove', element: el });

describe('elementStamp · 这一版是什么时候写的', () => {
  it('读 updatedAt', () => {
    expect(elementStamp(shape('a', 0, '2026-05-01T00:00:00.000Z'))).toBe(Date.parse('2026-05-01T00:00:00.000Z'));
  });

  it('没有 updatedAt 就退到 createdAt', () => {
    const el = { ...shape('a', 0, ''), meta: { createdAt: '2026-02-02T00:00:00.000Z' } } as CanvasElement;
    expect(elementStamp(el)).toBe(Date.parse('2026-02-02T00:00:00.000Z'));
  });

  it('时间读不出来当作最旧（负数），不能是 NaN', () => {
    const el = shape('a', 0, '不知道');
    expect(elementStamp(el)).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe('resolveRemoteOps · 逐元素比时间', () => {
  it('远端更新更晚：应用', () => {
    const local = shape('a', 0, '2026-05-01T00:00:00.000Z');
    const remote = shape('a', 50, '2026-05-01T00:00:05.000Z');
    expect(resolveRemoteOps([local], [update(remote)])).toEqual({ ops: [update(remote)], skipped: 0 });
  });

  it('本地更新更晚：丢掉远端这一条', () => {
    const local = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const remote = shape('a', 50, '2026-05-01T00:00:05.000Z');
    expect(resolveRemoteOps([local], [update(remote)])).toEqual({ ops: [], skipped: 1 });
  });

  it('只丢冲突的那条，同一条 patch 里改别的元素照常应用', () => {
    const localA = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const localB = shape('b', 0, '2026-05-01T00:00:01.000Z');
    const staleA = shape('a', 50, '2026-05-01T00:00:05.000Z');
    const freshB = shape('b', 80, '2026-05-01T00:00:07.000Z');
    const result = resolveRemoteOps([localA, localB], [update(staleA), update(freshB)]);
    expect(result.ops).toEqual([update(freshB)]);
    expect(result.skipped).toBe(1);
  });

  it('远端删掉一个我刚改过的元素：保留我的', () => {
    const local = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const staleSnapshot = shape('a', 0, '2026-05-01T00:00:01.000Z');
    expect(resolveRemoteOps([local], [remove(staleSnapshot)])).toEqual({ ops: [], skipped: 1 });
  });

  it('远端删掉一个我没再动过的元素：照删', () => {
    const local = shape('a', 0, '2026-05-01T00:00:01.000Z');
    const snapshot = shape('a', 0, '2026-05-01T00:00:09.000Z');
    expect(resolveRemoteOps([local], [remove(snapshot)]).ops).toHaveLength(1);
  });

  it('删一个本地已经不存在的元素：放行（删除本来就幂等）', () => {
    const gone = shape('gone', 0, '2026-05-01T00:00:01.000Z');
    expect(resolveRemoteOps([], [remove(gone)]).ops).toHaveLength(1);
  });

  it('更新一个本地不存在的元素：跳过，不报错连累整条 patch', () => {
    const ghost = shape('ghost', 0, '2026-05-01T00:00:01.000Z');
    expect(resolveRemoteOps([], [update(ghost)])).toEqual({ ops: [], skipped: 1 });
  });

  it('新增一个 id 已存在的元素：谁新留谁，远端更新时自动转为 update 防重复 ID', () => {
    const local = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const older = shape('a', 50, '2026-05-01T00:00:01.000Z');
    const newer = shape('a', 50, '2026-05-01T00:00:20.000Z');
    expect(resolveRemoteOps([local], [{ kind: 'add', element: older }]).ops).toHaveLength(0);
    const resolved = resolveRemoteOps([local], [{ kind: 'add', element: newer }]);
    expect(resolved.ops).toEqual([{ kind: 'update', before: local, after: newer }]);
  });

  it('时间戳完全相同时应用远端（平局算「最后到的赢」）', () => {
    const stamp = '2026-05-01T00:00:05.000Z';
    const local = shape('a', 0, stamp);
    const remote = shape('a', 50, stamp);
    expect(resolveRemoteOps([local], [update(remote)]).ops).toHaveLength(1);
  });

  it('force：全部照单全收（房间快照要能盖掉本机）', () => {
    const local = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const remote = shape('a', 50, '2026-05-01T00:00:01.000Z');
    expect(resolveRemoteOps([local], [update(remote)], { force: true })).toEqual({ ops: [update(remote)], skipped: 0 });
  });

  it('不改传入的数组', () => {
    const local = shape('a', 0, '2026-05-01T00:00:09.000Z');
    const ops = [update(shape('a', 50, '2026-05-01T00:00:01.000Z'))];
    const snapshot = JSON.stringify({ local, ops });
    resolveRemoteOps([local], ops);
    expect(JSON.stringify({ local, ops })).toBe(snapshot);
  });
});