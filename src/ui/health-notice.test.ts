import { afterEach, describe, expect, it } from 'vitest';
import { analyzeCanvas, type AnalysisReport, type Finding } from '../agent/analysis';
import {
  buildHealthNotice,
  findingSignature,
  loadDismissedItems,
  loadDismissedSignature,
  noticeSignature,
  NOTICE_MAX_IDS,
  saveDismissedItems,
  saveDismissedSignature,
} from './health-notice';
import type { CanvasElement, ShapeElement } from '../types/canvas';

const AT = '2026-01-01T00:00:00.000Z';

function shape(id: string, x = 0, y = 0, text = id): ShapeElement {
  return {
    id, type: 'shape', shape: 'rect', x, y, width: 160, height: 60, rotation: 0, text,
    z: 1, style: {}, meta: { createdAt: AT, updatedAt: AT },
  };
}

function finding(core: Partial<Finding> & Pick<Finding, 'kind' | 'elementIds'>): Finding {
  return {
    kind: core.kind,
    severity: core.severity ?? 'info',
    elementIds: core.elementIds,
    title: core.title ?? `${core.kind} 标题`,
    detail: core.detail ?? '',
    suggestion: core.suggestion ?? '',
  };
}

function report(findings: Finding[]): AnalysisReport {
  return {
    findings,
    stats: { elementCount: 0, geometricCount: 0, connectorCount: 0, isolatedCount: 0 },
  };
}

describe('画布体检提示 · 干净就不许说话', () => {
  it('一条结论都没有时返回 null（空画布、示例画布都不弹）', () => {
    expect(buildHealthNotice(report([]))).toBeNull();
  });

  it('真的 analyzeCanvas 跑一张干净画布也返回 null', () => {
    // 两个框连起来，没有重叠、没有重复、没有孤立 —— 画完的图不该被提示打扰。
    const elements: CanvasElement[] = [
      shape('a', 0, 0, '开始'),
      shape('b', 0, 200, '结束'),
      {
        id: 'c1', type: 'connector', z: 2,
        from: { kind: 'element', elementId: 'a', anchor: 'bottom' },
        to: { kind: 'element', elementId: 'b', anchor: 'top' },
        routing: 'elbow', label: '', style: {},
        meta: { createdAt: AT, updatedAt: AT },
      },
    ];
    expect(buildHealthNotice(analyzeCanvas(elements))).toBeNull();
  });
});

describe('画布体检提示 · 只报真正硬伤（warn），屏蔽 info 噪音', () => {
  it('只有 info（孤立、差几像素对齐、向上回边）时返回 null，绝不打扰界面', () => {
    const notice = buildHealthNotice(
      report([
        finding({ kind: 'isolated', elementIds: ['a'], title: '「开始」没连线' }),
        finding({ kind: 'nearly_aligned', elementIds: ['b'], title: '「结束」差 3px 对齐' }),
        finding({ kind: 'hierarchy', elementIds: ['c'], title: '1 条线从下往上指' }),
      ]),
    );
    expect(notice).toBeNull();
  });

  it('有 warn 时只数 warn 并返回分条 items（含单条指纹），info 不把数字做大', () => {
    const notice = buildHealthNotice(
      report([
        finding({ kind: 'isolated', elementIds: ['a'] }),
        finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn', title: '「b」和「c」叠住了' }),
      ]),
    );
    expect(notice?.tone).toBe('warn');
    expect(notice?.count).toBe(1);
    expect(notice?.headline).toBe('「b」和「c」叠住了');
    expect(notice?.items).toEqual([
      {
        kind: 'overlap',
        title: '「b」和「c」叠住了',
        detail: '',
        suggestion: '',
        elementIds: ['b', 'c'],
        signature: 'overlap:b,c',
      },
    ]);
  });

  it('逐条忽略某条异常提醒后只过滤该条，不影响其余提醒；全部忽略后返回 null', () => {
    const f1 = finding({ kind: 'duplicate', severity: 'warn', elementIds: ['d1', 'd2'], title: '两处重复' });
    const f2 = finding({ kind: 'crossing', severity: 'warn', elementIds: ['e1', 'e2'], title: '两条线交叉' });
    const rep = report([f1, f2]);

    const afterOne = buildHealthNotice(rep, new Set([findingSignature(f1)]));
    expect(afterOne?.count).toBe(1);
    expect(afterOne?.items.map((i) => i.title)).toEqual(['两条线交叉']);

    const afterAll = buildHealthNotice(rep, new Set([findingSignature(f1), findingSignature(f2)]));
    expect(afterAll).toBeNull();
  });

  it('逐条忽略列表可正常持久化读写与清空', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      },
      removeItem: (key: string) => {
        memory.delete(key);
      },
    };
    saveDismissedItems(['overlap:a,b', 'crossing:e1,e2', 'overlap:a,b'], storage);
    expect(loadDismissedItems(storage)).toEqual(['overlap:a,b', 'crossing:e1,e2']);
    saveDismissedItems([], storage);
    expect(loadDismissedItems(storage)).toEqual([]);
  });

  it('多条 warn 时仅限制摘要，展开列表仍可查看全部明细', () => {
    const notice = buildHealthNotice(
      report(
        ['a', 'b', 'c', 'd'].map((id) =>
          finding({ kind: 'overlap', severity: 'warn', elementIds: [id], title: `「${id}」重叠` }),
        ),
      ),
    );
    expect(notice?.count).toBe(4);
    expect(notice?.headline).toBe('4 处异常 · 「a」重叠');
    expect(notice?.detail.split(' · ')).toHaveLength(2);
    expect(notice?.items).toHaveLength(4);
  });

  it('只有一条时不写「1 处异常」，标题本身就是一句话', () => {
    const notice = buildHealthNotice(
      report([finding({ kind: 'duplicate', elementIds: ['a', 'b'], severity: 'warn', title: '两个框内容一样' })]),
    );
    expect(notice?.headline).toBe('两个框内容一样');
    expect(notice?.detail).toBe('');
  });

  it('刚新建未改名的占位图形（「形状」）不算重复异常，返回 null', () => {
    const notice = buildHealthNotice(analyzeCanvas([shape('s1', 0, 0, '形状'), shape('s2', 300, 0, '形状')]));
    expect(notice).toBeNull();
  });
});

describe('画布体检提示 · 指纹只认「哪类问题 + 牵涉谁」', () => {
  it('同批结论换个顺序，指纹一样', () => {
    const a = finding({ kind: 'isolated', elementIds: ['a'] });
    const b = finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn' });
    expect(noticeSignature([a, b])).toBe(noticeSignature([b, a]));
  });

  it('ids 顺序不影响指纹', () => {
    const one = finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn' });
    const two = finding({ kind: 'overlap', elementIds: ['c', 'b'], severity: 'warn' });
    expect(noticeSignature([one])).toBe(noticeSignature([two]));
  });

  it('问题消失或换了一处，指纹就变（提示该重新出现）', () => {
    const before = noticeSignature([finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn' })]);
    const after = noticeSignature([finding({ kind: 'overlap', elementIds: ['b', 'd'], severity: 'warn' })]);
    expect(before).not.toBe(after);
  });
});

describe('画布体检提示 · 「看一下」选中谁', () => {
  it('多个结论里重复的 id 只留一次，并按出现顺序', () => {
    const notice = buildHealthNotice(
      report([
        finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn' }),
        finding({ kind: 'nearly_aligned', elementIds: ['c', 'a'] }),
      ]),
    );
    expect(notice?.elementIds).toEqual(['b', 'c']);
  });

  it('id 太多时有上限，不会把整张画布框进来', () => {
    const many = Array.from({ length: NOTICE_MAX_IDS + 10 }, (_, i) => `n${i}`);
    const notice = buildHealthNotice(report([finding({ kind: 'overlap', severity: 'warn', elementIds: many })]));
    expect(notice?.elementIds).toHaveLength(NOTICE_MAX_IDS);
  });
});

describe('「先不管」记在哪儿', () => {
  afterEach(() => {
    saveDismissedSignature(null);
  });

  it('存下来的指纹读得回来，清掉之后读不到', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => {
        memory.set(key, value);
      },
      removeItem: (key: string) => {
        memory.delete(key);
      },
    };
    saveDismissedSignature('overlap:a,b', storage);
    expect(loadDismissedSignature(storage)).toBe('overlap:a,b');
    saveDismissedSignature(null, storage);
    expect(loadDismissedSignature(storage)).toBeNull();
  });

  it('没有 sessionStorage 的环境里照样不抛（测试环境就是这种）', () => {
    expect(() => saveDismissedSignature('x')).not.toThrow();
    expect(() => loadDismissedSignature()).not.toThrow();
  });
});
