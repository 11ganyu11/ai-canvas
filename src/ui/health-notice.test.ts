import { afterEach, describe, expect, it } from 'vitest';
import { analyzeCanvas, type AnalysisReport, type Finding } from '../agent/analysis';
import {
  buildHealthNotice,
  loadDismissedSignature,
  noticeSignature,
  NOTICE_MAX_IDS,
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

describe('画布体检提示 · 先说严重的', () => {
  it('只有 info 时是 info 档，条数就是 info 的条数', () => {
    const notice = buildHealthNotice(
      report([
        finding({ kind: 'isolated', elementIds: ['a'], title: '「开始」没连线' }),
        finding({ kind: 'nearly_aligned', elementIds: ['b'], title: '「结束」差 3px 对齐' }),
      ]),
    );
    expect(notice?.tone).toBe('info');
    expect(notice?.count).toBe(2);
    expect(notice?.headline).toBe('2 处待改 · 「开始」没连线');
    expect(notice?.detail).toBe('「结束」差 3px 对齐');
  });

  it('有 warn 时只数 warn，info 不把数字做大', () => {
    const notice = buildHealthNotice(
      report([
        finding({ kind: 'isolated', elementIds: ['a'] }),
        finding({ kind: 'overlap', elementIds: ['b', 'c'], severity: 'warn', title: '「b」和「c」叠住了' }),
      ]),
    );
    expect(notice?.tone).toBe('warn');
    expect(notice?.count).toBe(1);
    expect(notice?.headline).toBe('「b」和「c」叠住了');
  });

  it('只有一条时不写「1 处：」，标题本身就是一句话', () => {
    const notice = buildHealthNotice(
      report([finding({ kind: 'duplicate', elementIds: ['a', 'b'], severity: 'warn', title: '两个框内容一样' })]),
    );
    expect(notice?.headline).toBe('两个框内容一样');
    expect(notice?.detail).toBe('');
  });

  it('最多念三条，多的留给「看一下」', () => {
    const notice = buildHealthNotice(
      report(
        ['a', 'b', 'c', 'd'].map((id) =>
          finding({ kind: 'isolated', elementIds: [id], title: `「${id}」没连线` }),
        ),
      ),
    );
    expect(notice?.count).toBe(4);
    expect(notice?.detail.split(' · ')).toHaveLength(2); // headline 一条 + detail 两条 = 3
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
    const notice = buildHealthNotice(report([finding({ kind: 'isolated', elementIds: many })]));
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
