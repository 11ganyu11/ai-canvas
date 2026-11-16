import { describe, expect, it } from 'vitest';
import { CANVAS_SCHEMA_VERSION, type CanvasPatch, type PatchOp, type ShapeElement } from '../types/canvas';
import { MAX_LOG_GROUPS, clockOf, detailOf, describeGroup, describeGroupBody, groupLog } from './log-groups';

function shape(id: string, text = id): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x: 0,
    y: 0,
    width: 100,
    height: 60,
    rotation: 0,
    text,
    style: {},
    z: 1,
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  };
}

let seq = 0;

function patch(source: CanvasPatch['source'], summary: string, ops: PatchOp[] = [], at = '2026-01-01T10:17:00.000Z'): CanvasPatch {
  seq += 1;
  return { id: `patch-${seq}`, ops, source, summary, createdAt: at };
}

function addOp(id: string): PatchOp {
  return { kind: 'add', element: shape(id) };
}

function updateOp(id: string): PatchOp {
  return { kind: 'update', before: shape(id), after: shape(id) };
}

function removeOp(id: string): PatchOp {
  return { kind: 'remove', element: shape(id) };
}

describe('groupLog · 把连着的一类改动合成一组', () => {
  it('空日志得到空数组', () => {
    expect(groupLog([])).toEqual([]);
  });

  it('连着三条用户操作合成一组', () => {
    const groups = groupLog([patch('user', 'a'), patch('user', 'b'), patch('user', 'c')]);

    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries.map((p) => p.summary)).toEqual(['a', 'b', 'c']);
    expect(groups[0]!.source).toBe('user');
  });

  it('中间夹一条 Agent 的就断开成两组', () => {
    const groups = groupLog([patch('user', 'a'), patch('user', 'b'), patch('agent', 'c'), patch('user', 'd')]);

    expect(groups.map((g) => g.source)).toEqual(['user', 'agent', 'user']);
    expect(groups.map((g) => g.entries.length)).toEqual([2, 1, 1]);
  });

  it('两类交替出现就一组一条，不会被合并', () => {
    const groups = groupLog([patch('agent', 'a'), patch('user', 'b'), patch('agent', 'c')]);

    expect(groups.map((g) => g.source)).toEqual(['agent', 'user', 'agent']);
  });

  it('system（撤销）单独成组，不并进相邻的 Agent 组', () => {
    const groups = groupLog([patch('agent', 'a'), patch('system', '撤销：a'), patch('agent', 'b')]);

    expect(groups.map((g) => g.source)).toEqual(['agent', 'system', 'agent']);
  });

  it('组的 id 用第一条改动的 id，React key 要稳定', () => {
    const a = patch('user', 'a');
    const groups = groupLog([a, patch('user', 'b')]);

    expect(groups[0]!.id).toBe(a.id);
  });

  it('组里的条目保持从旧到新', () => {
    const groups = groupLog([patch('user', 'first'), patch('user', 'second')]);

    expect(groups[0]!.entries[0]!.summary).toBe('first');
  });

  it('不改动传进来的数组', () => {
    const list = [patch('user', 'a'), patch('user', 'b')];
    const before = JSON.stringify(list);
    groupLog(list);

    expect(JSON.stringify(list)).toBe(before);
  });
});

describe('clockOf · 时刻', () => {
  it('从 ISO 时间戳里取时分', () => {
    // 本地时区，字符串本身是 UTC，这里只断言形状（HH:MM）。
    expect(clockOf('2026-01-01T10:17:00.000Z')).toMatch(/^\d{2}:\d{2}$/u);
  });

  it('时间戳坏掉时给空串，不要把 Invalid Date 印给用户', () => {
    expect(clockOf('不是时间')).toBe('');
  });
});

describe('describeGroup · 一行说清这一组', () => {
  it('用户的一组', () => {
    const groups = groupLog([patch('user', 'a'), patch('user', 'b'), patch('user', 'c', [], '2026-01-01T10:17:00.000Z')]);

    expect(describeGroup(groups[0]!)).toMatch(/^用户 · 3 次改动 · \d{2}:\d{2}$/u);
  });

  it('Agent 的一组', () => {
    const groups = groupLog([patch('agent', 'a')]);

    expect(describeGroup(groups[0]!)).toMatch(/^Agent · 1 次改动/u);
  });

  it('撤销单独成组时写「系统」，不要写「user」', () => {
    const groups = groupLog([patch('system', '撤销：a')]);

    expect(describeGroup(groups[0]!)).toMatch(/^系统/u);
  });
});

describe('describeGroupBody · 收起那一行的正文', () => {
  it('不重复来源（左边已经有小标了）', () => {
    const groups = groupLog([patch('agent', 'a'), patch('agent', 'b')]);

    expect(describeGroupBody(groups[0]!)).toMatch(/^2 次改动 · \d{2}:\d{2}$/u);
    expect(describeGroupBody(groups[0]!)).not.toContain('Agent');
  });
});

describe('detailOf · 展开之后每条的细节', () => {
  it('新增、更新、删除分别列出来', () => {
    const detail = detailOf(patch('agent', '一堆改动', [addOp('s-1'), updateOp('n1'), removeOp('c-2')]));

    expect(detail.added).toEqual(['s-1']);
    expect(detail.updated).toEqual(['n1']);
    expect(detail.removed).toEqual(['c-2']);
    expect(detail.detail).toContain('新增 s-1');
    expect(detail.detail).toContain('更新 n1');
    expect(detail.detail).toContain('删除 c-2');
  });

  it('没有 op 时给出空串，而不是「0 个」这种废话', () => {
    expect(detailOf(patch('user', '只改了选中')).detail).toBe('');
  });

  it('同一类元素太多时截断，并且说清还有几个', () => {
    const ops = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(addOp);
    const detail = detailOf(patch('agent', '八个', ops));

    expect(detail.added).toHaveLength(8);
    expect(detail.detail).toContain('等 8 个');
  });

  it('只列一类时不带多余的分号', () => {
    expect(detailOf(patch('agent', 'x', [addOp('s-1')])).detail).toBe('新增 s-1');
  });
});

describe('常量', () => {
  it('日志面板最多显示几组', () => {
    expect(MAX_LOG_GROUPS).toBeGreaterThanOrEqual(4);
    expect(MAX_LOG_GROUPS).toBeLessThanOrEqual(12);
  });

  it('schema 版本还是 1（这里只是提醒改契约要同步文档）', () => {
    expect(CANVAS_SCHEMA_VERSION).toBe(1);
  });
});
