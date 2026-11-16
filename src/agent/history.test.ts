import { describe, expect, it } from 'vitest';

import type { CanvasPatch, NoteElement, PatchOp } from '../types/canvas';
import {
  DEFAULT_HISTORY_LIMIT,
  MAX_HISTORY_LIMIT,
  renderHistory,
  summarizeHistory,
} from './history';

/**
 * 时间用「本地时刻」构造再转成 ISO —— 这样不管跑测试的机器在哪个时区，
 * `new Date(iso).getHours()` 都会拿回同一个数字，断言才稳定。
 */
function at(hour: number, minute: number): string {
  return new Date(2026, 0, 15, hour, minute, 30).toISOString();
}

/** 元素字面量很长，写个小工厂免得每处都抄一遍 style / meta。 */
function noteElement(id: string, z: number, text: string): NoteElement {
  return {
    id,
    type: 'note',
    x: 0,
    y: 0,
    width: 200,
    height: 120,
    rotation: 0,
    text,
    z,
    style: {},
    meta: { createdAt: '2026-01-15T00:00:00.000Z', updatedAt: '2026-01-15T00:00:00.000Z' },
  };
}

const oneOp: PatchOp[] = [{ kind: 'add', element: noteElement('n1', 1, '便签') }];

function patch(over: Partial<CanvasPatch> = {}): CanvasPatch {
  return {
    id: 'patch-1',
    ops: oneOp,
    source: 'user',
    actor: 'user:local',
    summary: '创建 1 个元素：1 个便签',
    createdAt: at(14, 30),
    ...over,
  };
}

describe('summarizeHistory · 取哪几条', () => {
  it('没有日志时什么都不返回，统计也是零', () => {
    const r = summarizeHistory([]);
    expect(r.entries).toEqual([]);
    expect(r.stats.total).toBe(0);
    expect(r.stats.shown).toBe(0);
    expect(r.stats.bySource).toEqual({ user: 0, agent: 0, system: 0 });
    expect(r.stats.byActor).toEqual([]);
  });

  it('最老的在前 —— 看历史是顺着读的，不是倒着读的', () => {
    const r = summarizeHistory([
      patch({ id: 'p1', createdAt: at(14, 0), summary: '第一件' }),
      patch({ id: 'p2', createdAt: at(14, 5), summary: '第二件' }),
      patch({ id: 'p3', createdAt: at(14, 9), summary: '第三件' }),
    ]);
    expect(r.entries.map((e) => e.summary)).toEqual(['第一件', '第二件', '第三件']);
  });

  it('超过上限时丢最老的、留最近的', () => {
    const patches = Array.from({ length: 10 }, (_, i) =>
      patch({ id: `p${i}`, createdAt: at(10, i), summary: `第 ${i} 件` }),
    );
    const r = summarizeHistory(patches, 3);
    expect(r.entries.map((e) => e.summary)).toEqual(['第 7 件', '第 8 件', '第 9 件']);
  });

  it('limit 传 0 或者负数按 1 算 —— 不能返回空手让人以为没改过', () => {
    const patches = [patch({ id: 'p1', createdAt: at(14, 0) }), patch({ id: 'p2', createdAt: at(14, 5) })];
    expect(summarizeHistory(patches, 0).entries).toHaveLength(1);
    expect(summarizeHistory(patches, -5).entries).toHaveLength(1);
    expect(summarizeHistory(patches, 0).entries[0]!.id).toBe('p2');
  });

  it('limit 超过上限被钳到上限', () => {
    const patches = Array.from({ length: 5 }, (_, i) => patch({ id: `p${i}`, createdAt: at(10, i) }));
    expect(summarizeHistory(patches, 99999).entries).toHaveLength(5);
    expect(MAX_HISTORY_LIMIT).toBeGreaterThanOrEqual(DEFAULT_HISTORY_LIMIT);
  });

  it('不改传进来的数组', () => {
    const patches = [patch({ id: 'p1', createdAt: at(14, 0) })];
    const copy = [...patches];
    summarizeHistory(patches, 5);
    expect(patches).toEqual(copy);
  });
});

describe('summarizeHistory · 一条长什么样', () => {
  it('带 id、摘要、操作条数、actor、source', () => {
    const twoOps: PatchOp[] = [
      ...oneOp,
      { kind: 'remove', element: noteElement('n2', 2, '另一张') },
    ];
    const r = summarizeHistory([
      patch({ id: 'p9', summary: '创建 2 个元素', ops: twoOps, actor: 'agent:local', source: 'agent' }),
    ]);
    const e = r.entries[0]!;
    expect(e.id).toBe('p9');
    expect(e.summary).toBe('创建 2 个元素');
    expect(e.opCount).toBe(2);
    expect(e.actor).toBe('Agent');
    expect(e.source).toBe('agent');
  });

  it('时刻是「时:分」，补零成两位', () => {
    const r = summarizeHistory([patch({ createdAt: at(9, 5) })]);
    expect(r.entries[0]!.clock).toBe('09:05');
  });

  it('下午的时刻用 24 小时制，不是 12 小时制', () => {
    const r = summarizeHistory([patch({ createdAt: at(14, 30) })]);
    expect(r.entries[0]!.clock).toBe('14:30');
  });

  it('时间戳坏了不至于把整条记录丢掉，只是没有时刻', () => {
    const r = summarizeHistory([patch({ createdAt: 'not-a-date', summary: '某件事' })]);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]!.summary).toBe('某件事');
    expect(r.entries[0]!.clock).toBe('');
  });

  it('patch 没记 actor 时退回按 source 说 —— 别让汇总里出现 undefined', () => {
    const r = summarizeHistory([
      patch({ id: 'p1', createdAt: at(10, 0), actor: undefined, source: 'agent' }),
      patch({ id: 'p2', createdAt: at(10, 1), actor: undefined, source: 'user' }),
      patch({ id: 'p3', createdAt: at(10, 2), actor: undefined, source: 'system' }),
    ]);
    expect(r.entries.map((e) => e.actor)).toEqual(['Agent', '用户', '系统']);
    expect(r.stats.byActor.map((a) => a.actor).sort()).toEqual(['Agent', '用户', '系统']);
    expect(renderHistory(r)).not.toContain('undefined');
  });
});

describe('summarizeHistory · 统计覆盖整份日志', () => {
  it('total 是日志总条数，不是这次返回的条数', () => {
    const patches = Array.from({ length: 8 }, (_, i) => patch({ id: `p${i}`, createdAt: at(10, i) }));
    const r = summarizeHistory(patches, 3);
    expect(r.stats.total).toBe(8);
    expect(r.stats.shown).toBe(3);
  });

  it('bySource 数的是全部，不是被 limit 切掉之后剩下的那几条', () => {
    const patches = [
      patch({ id: 'p1', createdAt: at(10, 0), source: 'user' }),
      patch({ id: 'p2', createdAt: at(10, 1), source: 'agent' }),
      patch({ id: 'p3', createdAt: at(10, 2), source: 'agent' }),
      patch({ id: 'p4', createdAt: at(10, 3), source: 'system' }),
    ];
    const r = summarizeHistory(patches, 1);
    expect(r.stats.bySource).toEqual({ user: 1, agent: 2, system: 1 });
  });

  it('byActor 按次数从多到少排', () => {
    const patches = [
      patch({ id: 'p1', createdAt: at(10, 0), actor: 'user:local' }),
      patch({ id: 'p2', createdAt: at(10, 1), actor: 'agent:local' }),
      patch({ id: 'p3', createdAt: at(10, 2), actor: 'agent:local' }),
      patch({ id: 'p4', createdAt: at(10, 3), actor: 'agent:local' }),
    ];
    const r = summarizeHistory(patches);
    expect(r.stats.byActor).toEqual([
      { actor: 'Agent', count: 3 },
      { actor: '用户', count: 1 },
    ]);
  });

  it('次数一样时按名字排 —— 不定序会让同样的问题每次答案不一样', () => {
    const patches = [
      patch({ id: 'p1', createdAt: at(10, 0), actor: 'zoe' }),
      patch({ id: 'p2', createdAt: at(10, 1), actor: 'amy' }),
    ];
    expect(summarizeHistory(patches).stats.byActor.map((a) => a.actor)).toEqual(['amy', 'zoe']);
  });

  it('firstClock / lastClock 是整份日志的首尾', () => {
    const patches = [
      patch({ id: 'p1', createdAt: at(9, 0) }),
      patch({ id: 'p2', createdAt: at(11, 30) }),
      patch({ id: 'p3', createdAt: at(10, 15) }),
    ];
    const r = summarizeHistory(patches);
    expect(r.stats.firstClock).toBe('09:00');
    expect(r.stats.lastClock).toBe('10:15');
  });
});

describe('renderHistory · 给模型和用户看的那段话', () => {
  it('没有记录时直说，不要输出空表头', () => {
    const text = renderHistory(summarizeHistory([]));
    expect(text).toContain('还没有');
    expect(text).not.toContain('最近');
  });

  it('说清一共几次、都有谁动过', () => {
    const text = renderHistory(
      summarizeHistory([
        patch({ id: 'p1', createdAt: at(10, 0), actor: 'user:local', source: 'user' }),
        patch({ id: 'p2', createdAt: at(10, 1), actor: 'agent:local', source: 'agent' }),
        patch({ id: 'p3', createdAt: at(10, 2), actor: 'agent:local', source: 'agent' }),
      ]),
    );
    expect(text).toContain('3 次改动');
    // 印的是人话版：`agent:local` → Agent，`user:local`（v1 默认署名）→ 用户。
    // 原文写出来没人看得懂，而且 `local` 看起来像第三个人的名字。
    expect(text).toContain('Agent');
    expect(text).toContain('用户');
    expect(text).not.toContain(':local');
  });

  it('每条前面有序号和时刻', () => {
    const text = renderHistory(
      summarizeHistory([
        patch({ id: 'p1', createdAt: at(14, 30), summary: '创建 1 个元素' }),
        patch({ id: 'p2', createdAt: at(14, 31), summary: '更新 1 个元素' }),
      ]),
    );
    expect(text).toContain('1. 14:30');
    expect(text).toContain('2. 14:31');
    expect(text).toContain('创建 1 个元素');
  });

  it('被 limit 截断时说清「一共几条、这里给了几条」', () => {
    const patches = Array.from({ length: 10 }, (_, i) => patch({ id: `p${i}`, createdAt: at(10, i) }));
    const text = renderHistory(summarizeHistory(patches, 3));
    expect(text).toContain('10');
    expect(text).toContain('3');
  });

  it('不写 Markdown —— 这段可能被原样显示给用户，星号和井号会很扎眼', () => {
    const text = renderHistory(
      summarizeHistory([
        patch({ id: 'p1', createdAt: at(10, 0), summary: '创建 1 个元素：1 个便签' }),
        patch({ id: 'p2', createdAt: at(10, 1), summary: '撤销：创建 1 个元素：1 个便签' }),
      ]),
    );
    expect(text).not.toContain('**');
    expect(text).not.toContain('##');
    expect(text).not.toMatch(/^\s*[-*] /mu);
  });

  it('撤销也照样列出来 —— 它是履历，不是只记好消息的宣传稿', () => {
    const text = renderHistory(
      summarizeHistory([patch({ id: 'p1', createdAt: at(10, 0), summary: '撤销：创建 1 个元素' })]),
    );
    expect(text).toContain('撤销：创建 1 个元素');
  });
});

describe('多个人一起改的时候，汇报里要分得清谁是谁', () => {
  it('署名写成 `user:张三` 时，汇报里印的是「张三」而不是原文', () => {
    const report = summarizeHistory([
      patch({ id: 'p1', actor: 'user:张三', summary: '改了 A' }),
      patch({ id: 'p2', actor: 'user:李四', summary: '改了 B' }),
      patch({ id: 'p3', source: 'agent', actor: 'agent:local', summary: '建了 3 个元素' }),
    ]);
    const text = renderHistory(report);
    expect(text).toContain('张三');
    expect(text).toContain('李四');
    expect(text).not.toContain('user:');
  });

  it('统计按人分开数，不是笼统一句「用户 N 次」', () => {
    const report = summarizeHistory([
      patch({ id: 'p1', actor: 'user:张三', summary: '一' }),
      patch({ id: 'p2', actor: 'user:张三', summary: '二' }),
      patch({ id: 'p3', actor: 'user:李四', summary: '三' }),
    ]);
    expect(report.stats.byActor).toEqual([
      { actor: '张三', count: 2 },
      { actor: '李四', count: 1 },
    ]);
  });

  it('老数据没有 actor，回落「用户」而不是空白', () => {
    const old = patch({ id: 'p1', summary: '改了 A' });
    delete (old as { actor?: string }).actor;
    const report = summarizeHistory([old]);
    expect(report.entries[0]!.actor).toBe('用户');
    expect(renderHistory(report)).toContain('用户');
  });

  it('Agent 的 actor 显示成「Agent」，不写 agent:local', () => {
    const report = summarizeHistory([patch({ id: 'p1', source: 'agent', actor: 'agent:local', summary: '建了 3 个元素' })]);
    const text = renderHistory(report);
    expect(text).toContain('Agent');
    expect(text).not.toContain('local');
  });
});
