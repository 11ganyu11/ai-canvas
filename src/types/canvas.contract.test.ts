/**
 * 契约测试：证明 fixtures/expected-digests.json 里的每个值都能由 canvas.ts 的
 * 辅助函数算出来。
 *
 * 这是一个「防漂移」测试，不是功能测试 —— 它保证 A / B / C 三个人对
 * 坐标、degree、孤立元素的理解在同一页上。任何一个人改坏了契约的语义，
 * 这个文件会立刻红。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  computeDegrees,
  findIsolatedElements,
  getElementBounds,
  invertPatch,
  unionBounds,
  type Bounds,
  type CanvasDoc,
  type CanvasElement,
  type CanvasPatch,
  type ElementId,
  type ElementType,
  actorDisplayName,
} from './canvas';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

function loadJson<T>(relPath: string): T {
  return JSON.parse(readFileSync(resolve(repoRoot, relPath), 'utf8')) as T;
}

interface ExpectedDigests {
  bounds: Record<ElementId, Bounds>;
  degree: Record<ElementId, number>;
  isolatedElementIds: ElementId[];
  countsByType: Record<ElementType, number>;
  contentBounds: Bounds;
  connectivity: Array<{ connector: ElementId; from: ElementId; to: ElementId; label: string }>;
}

const doc = loadJson<CanvasDoc>('fixtures/sample-canvas.json');
const expected = loadJson<ExpectedDigests>('fixtures/expected-digests.json');

const byId = new Map<ElementId, CanvasElement>(doc.elements.map((el) => [el.id, el]));
const lookup = (id: ElementId) => byId.get(id);

describe('fixtures/sample-canvas.json 自身的一致性', () => {
  it('schemaVersion 是 1', () => {
    expect(doc.schemaVersion).toBe(1);
  });

  it('元素数量与 id 唯一性', () => {
    expect(doc.elements).toHaveLength(7);
    expect(byId.size).toBe(doc.elements.length);
  });

  it('elements 按 z 升序存放（契约不变量）', () => {
    const zs = doc.elements.map((el) => el.z);
    expect(zs).toEqual([...zs].sort((a, b) => a - b));
  });

  it('z 不是数组下标（刻意留了间隔，防止有人混用两者）', () => {
    const zs = doc.elements.map((el) => el.z);
    expect(zs).not.toEqual(zs.map((_, i) => i));
  });

  it('所有连线都指向存在的元素', () => {
    for (const el of doc.elements) {
      if (el.type !== 'connector') continue;
      for (const ep of [el.from, el.to]) {
        if (ep.kind !== 'element') continue;
        expect(byId.has(ep.elementId), `${el.id} 指向了不存在的 ${ep.elementId}`).toBe(true);
        expect(lookup(ep.elementId)?.type).not.toBe('connector');
      }
    }
  });
});

describe('bounds 与 expected-digests.json 一致', () => {
  it('每个元素的包围盒都算得出预期值', () => {
    for (const [id, want] of Object.entries(expected.bounds)) {
      const el = byId.get(id);
      expect(el, `fixture 里缺少元素 ${id}`).toBeDefined();
      expect(getElementBounds(el!, lookup), `${id} 的 bounds 不符`).toEqual(want);
    }
  });

  it('连线的 bounds 是由端点派生出来的，不是存下来的', () => {
    const c1 = byId.get('c1')!;
    expect(c1.type).toBe('connector');
    expect('x' in c1, '连线不应该有 x 字段').toBe(false);
    expect(getElementBounds(c1, lookup)).toEqual(expected.bounds.c1);
  });
});

describe('degree 与孤立元素', () => {
  it('degree 与预期一致', () => {
    const degrees = computeDegrees(doc.elements);
    for (const [id, want] of Object.entries(expected.degree)) {
      expect(degrees.get(id), `${id} 的 degree 不符`).toBe(want);
    }
  });

  it('连线自身不计入 degree', () => {
    const degrees = computeDegrees(doc.elements);
    expect(degrees.has('c1')).toBe(false);
    expect(degrees.has('c2')).toBe(false);
  });

  it('孤立元素与预期一致', () => {
    const ids = findIsolatedElements(doc.elements).map((el) => el.id);
    expect(ids.sort()).toEqual([...expected.isolatedElementIds].sort());
  });
});

describe('画布级派生值', () => {
  it('countsByType 与预期一致', () => {
    const counts: Record<string, number> = {};
    for (const el of doc.elements) counts[el.type] = (counts[el.type] ?? 0) + 1;
    expect(counts).toEqual(expected.countsByType);
  });

  it('contentBounds 是全部元素的并集', () => {
    expect(unionBounds(doc.elements, lookup)).toEqual(expected.contentBounds);
  });

  it('漏传 lookup 会算错 —— 这正是这个测试存在的理由', () => {
    const wrong = unionBounds(doc.elements);
    expect(wrong).not.toEqual(expected.contentBounds);
    expect(wrong).toEqual({ x: 0, y: 0, width: 600, height: 460 });
  });

  it('空画布的并集是 null，不是全零', () => {
    expect(unionBounds([])).toBeNull();
  });
});

describe('connectivity 与预期一致', () => {
  it('连接关系逐条对得上', () => {
    const actual = doc.elements
      .filter((el) => el.type === 'connector')
      .map((el) => {
        const c = el as Extract<CanvasElement, { type: 'connector' }>;
        return {
          connector: c.id,
          from: c.from.kind === 'element' ? c.from.elementId : '(point)',
          to: c.to.kind === 'element' ? c.to.elementId : '(point)',
          label: c.label,
        };
      });
    expect(actual).toEqual(expected.connectivity);
  });
});

describe('patch 可逆性（撤销机制的地基）', () => {
  const note = byId.get('n1')!;

  it('remove 取反后变成 add，且元素快照完整', () => {
    const patch: CanvasPatch = {
      id: 'p1',
      ops: [{ kind: 'remove', element: note }],
      source: 'agent',
      toolCallId: 'call-1',
      summary: '删除便签',
      createdAt: '2026-11-15T06:00:00.000Z',
    };
    const inverse = invertPatch(patch);
    expect(inverse.ops).toHaveLength(1);
    expect(inverse.ops[0]).toEqual({ kind: 'add', element: note });
    expect(inverse.source).toBe('system');
  });

  it('update 取反后 before / after 互换', () => {
    const after: CanvasElement = { ...note, text: '改过的文本' } as CanvasElement;
    const patch: CanvasPatch = {
      id: 'p2',
      ops: [{ kind: 'update', before: note, after }],
      source: 'agent',
      summary: '改文本',
      createdAt: '2026-11-15T06:00:00.000Z',
    };
    const inverse = invertPatch(patch);
    expect(inverse.ops[0]).toEqual({ kind: 'update', before: after, after: note });
  });

  it('多条 op 取反后顺序颠倒（顺序错了会撤销出错）', () => {
    const a: CanvasElement = { ...note, id: 'x1' } as CanvasElement;
    const b: CanvasElement = { ...note, id: 'x2' } as CanvasElement;
    const patch: CanvasPatch = {
      id: 'p3',
      ops: [{ kind: 'add', element: a }, { kind: 'add', element: b }],
      source: 'agent',
      summary: '加两个',
      createdAt: '2026-11-15T06:00:00.000Z',
    };
    const inverse = invertPatch(patch);
    expect(inverse.ops.map((op) => (op.kind === 'remove' ? op.element.id : null))).toEqual(['x2', 'x1']);
  });

  it('撤销两次等于没做（对合性）', () => {
    const patch: CanvasPatch = {
      id: 'p4',
      ops: [{ kind: 'remove', element: note }],
      source: 'user',
      summary: '删便签',
      createdAt: '2026-11-15T06:00:00.000Z',
    };
    expect(invertPatch(invertPatch(patch)).ops).toEqual(patch.ops);
  });
});

describe('actorDisplayName · ActorId 变成人看得懂的名字', () => {
  it('user: 开头取后面那段', () => {
    expect(actorDisplayName('user:张三')).toBe('张三');
    expect(actorDisplayName('user:我')).toBe('我');
  });

  it('agent: 开头统一叫「Agent」—— local 是实现细节，写出来没人看得懂', () => {
    expect(actorDisplayName('agent:local')).toBe('Agent');
    expect(actorDisplayName('agent:deepseek-v4-flash')).toBe('Agent');
  });

  it('system 相关的就叫「系统」', () => {
    expect(actorDisplayName('system')).toBe('系统');
    expect(actorDisplayName('system:undo')).toBe('系统');
  });

  it('`user:local` 是 v1 的默认署名，印成「用户」而不是「local」', () => {
    // 印成「local 3 次」会让人以为画布上还有第三个人在改。
    expect(actorDisplayName('user:local')).toBe('用户');
  });

  it('认不出来的原样返回 —— 历史数据里可能有别的写法，猜错了比不猜更糟', () => {
    expect(actorDisplayName('someone')).toBe('someone');
  });

  it('空的和只有前缀的都回落一个能显示的词', () => {
    expect(actorDisplayName('')).toBe('未知');
    expect(actorDisplayName('user:')).toBe('用户');
    expect(actorDisplayName('agent:')).toBe('Agent');
  });
});
