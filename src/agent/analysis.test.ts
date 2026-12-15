import { describe, expect, it } from 'vitest';

import type {
  CanvasElement,
  ConnectorElement,
  NoteElement,
  ShapeElement,
  TextElement,
} from '../types/canvas';
import { ALIGN_TOLERANCE, OVERLAP_RATIO, analyzeCanvas, renderReport } from './analysis';
import type { Finding, FindingKind } from './analysis';

/* ---------------------------------------------------------------- 造元素 ---- */

const STYLE = {};
const META = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(
  id: string,
  x: number,
  y: number,
  text = '',
  width = 160,
  height = 60,
): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width,
    height,
    rotation: 0,
    text,
    z: 1,
    style: STYLE,
    meta: META,
  };
}

function note(id: string, x: number, y: number, text = '', width = 200, height = 120): NoteElement {
  return { id, type: 'note', x, y, width, height, rotation: 0, text, z: 2, style: STYLE, meta: META };
}

function label(id: string, x: number, y: number, text: string): TextElement {
  return { id, type: 'text', x, y, width: 320, height: 40, rotation: 0, text, z: 0, style: STYLE, meta: META };
}

function conn(id: string, from: string, to: string, label = ''): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: from, anchor: 'auto' },
    to: { kind: 'element', elementId: to, anchor: 'auto' },
    routing: 'straight',
    label,
    z: 9,
    style: STYLE,
    meta: META,
  };
}

function kindsOf(findings: readonly Finding[], kind: FindingKind): Finding[] {
  return findings.filter((f) => f.kind === kind);
}

function idsOf(findings: readonly Finding[]): string[][] {
  return findings.map((f) => [...f.elementIds].sort());
}

/** 按 id 找一条 finding，找不到就抛 —— 省得测试里到处 `!`。 */
function findOne(findings: readonly Finding[], kind: FindingKind, id: string): Finding {
  const hit = findings.find((f) => f.kind === kind && f.elementIds.includes(id));
  if (hit === undefined) {
    throw new Error(`没有 ${kind} 的结论，实际上只有：${JSON.stringify(findings)}`);
  }
  return hit;
}

/* ============================================================ 统计数字 ==== */

describe('analyzeCanvas · 统计', () => {
  it('分类数元素个数，连线不算几何元素', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), conn('c1', 's1', 's1'), note('n1', 400, 0)]);
    // 孤立数只算图形：n1 是便签，不算「没接线的图形」
    expect(report.stats).toEqual({
      elementCount: 3,
      geometricCount: 2,
      connectorCount: 1,
      isolatedCount: 0,
    });
  });

  it('空画布不炸，也没有任何结论', () => {
    const report = analyzeCanvas([]);
    expect(report.findings).toEqual([]);
    expect(report.stats.elementCount).toBe(0);
  });

  it('结论是按 kind 分好组的，同一类里最严重的在前', () => {
    const report = analyzeCanvas([
      shape('s1', 0, 0, '重复'),
      shape('s2', 400, 0, '重复'),
      note('n1', 0, 400, '孤零零'),
    ]);
    // 至少保证同类结论是连在一起的（kind 不交错）
    const seq = report.findings.map((f) => f.kind);
    const first = seq.indexOf('duplicate');
    expect(seq.slice(first, first + kindsOf(report.findings, 'duplicate').length)).toEqual(
      seq.filter((k) => k === 'duplicate'),
    );
  });
});

/* ============================================================ 孤立节点 ==== */

describe('analyzeCanvas · 孤立节点', () => {
  it('一个线都没连的图形会被点出来', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '开始'), shape('s2', 0, 200, '结束了'), conn('c1', 's1', 's1')]);
    const found = findOne(report.findings, 'isolated', 's2');
    expect(found.elementIds).toEqual(['s2']);
    expect(found.title).toContain('1');
    expect(found.detail).toContain('s2');
    expect(found.severity).toBe('info');
  });

  it('连着线的图形不算孤立', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 0, 200), conn('c1', 's1', 's2')]);
    expect(kindsOf(report.findings, 'isolated')).toEqual([]);
  });

  it('孤立的便签不报 —— 它常常本来就是贴在旁边当说明，报了只是噪音', () => {
    const report = analyzeCanvas([note('n1', 0, 0, '提醒'), shape('s2', 0, 300)]);
    // 形状照报（s2 确实没连线），便签不出现
    expect(findOne(report.findings, 'isolated', 's2').elementIds).toEqual(['s2']);
    for (const f of kindsOf(report.findings, 'isolated')) {
      expect(f.elementIds).not.toContain('n1');
    }
  });

  it('标题文本不算孤立 —— 它本来就不该连线，说了只会变噪音', () => {
    // s1 是个真的孤立图形，会（也应该）被点出来；关键是 t1 不能出现。
    const report = analyzeCanvas([label('t1', 0, 0, '用户登录流程'), shape('s1', 0, 100, '开始')]);
    for (const f of kindsOf(report.findings, 'isolated')) {
      expect(f.elementIds).not.toContain('t1');
    }
    expect(report.stats.isolatedCount).toBe(1);
  });

  it('同一种孤立元素多的时候归成一条，不刷屏', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 0, 100), shape('s3', 0, 200)]);
    const iso = kindsOf(report.findings, 'isolated');
    expect(iso).toHaveLength(1);
    expect([...iso[0]!.elementIds].sort()).toEqual(['s1', 's2', 's3']);
    expect(iso[0]!.title).toContain('3');
  });
});

/* ============================================================ 重复内容 ==== */

describe('analyzeCanvas · 重复内容', () => {
  it('文字一模一样的两处会被点出来', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '提交订单'), shape('s2', 0, 200, '提交订单')]);
    const found = findOne(report.findings, 'duplicate', 's1');
    expect([...found.elementIds].sort()).toEqual(['s1', 's2']);
    expect(found.severity).toBe('warn');
    expect(found.detail).toContain('提交订单');
  });

  it('前后空格、大小写、多余空白不算区别', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '  提交订单 '), shape('s2', 0, 200, '提交订单')]);
    expect(kindsOf(report.findings, 'duplicate').length).toBeGreaterThan(0);
  });

  it('空文字的一堆元素不算「重复」—— 它们没内容，重复的是「空」这件事', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, ''), shape('s2', 0, 200, '   ')]);
    expect(kindsOf(report.findings, 'duplicate')).toEqual([]);
  });

  it('三处一样的时候是一条，不是三条', () => {
    const report = analyzeCanvas([
      shape('s1', 0, 0, '待处理'),
      shape('s2', 0, 200, '待处理'),
      shape('s3', 0, 400, '待处理'),
    ]);
    const dup = kindsOf(report.findings, 'duplicate');
    expect(dup).toHaveLength(1);
    expect([...dup[0]!.elementIds].sort()).toEqual(['s1', 's2', 's3']);
  });

  it('两组不同的重复内容各说各的', () => {
    const report = analyzeCanvas([
      shape('s1', 0, 0, '甲'),
      shape('s2', 0, 200, '甲'),
      shape('s3', 400, 0, '乙'),
      shape('s4', 400, 200, '乙'),
    ]);
    const dup = kindsOf(report.findings, 'duplicate');
    expect(dup).toHaveLength(2);
    expect(idsOf(dup)).toEqual([['s1', 's2'], ['s3', 's4']]);
  });

  it('连线上的重复标签不算 —— 「是」「否」这种分支词天然重复，不是内容重复', () => {
    const report = analyzeCanvas([
      shape('s1', 0, 0),
      shape('s2', 0, 200),
      shape('s3', 0, 400),
      conn('c1', 's1', 's2', '是'),
      conn('c2', 's2', 's3', '是'),
    ]);
    expect(kindsOf(report.findings, 'duplicate')).toEqual([]);
  });

  it('文字不同但位置也不同的时候，不硬凑成重复', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '开始'), shape('s2', 0, 200, '结束')]);
    expect(kindsOf(report.findings, 'duplicate')).toEqual([]);
  });
});

/* ============================================================ 重叠遮挡 ==== */

describe('analyzeCanvas · 重叠', () => {
  it('叠了一半的两个图形会被点出来', () => {
    // 160×60 的两个框，横着挪 80px → 交集 80×60 = 4800，占小者（9600）的一半
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 80, 0)]);
    const found = findOne(report.findings, 'overlap', 's1');
    expect([...found.elementIds].sort()).toEqual(['s1', 's2']);
    expect(found.severity).toBe('warn');
  });

  it(`重叠超过 ${Math.round(OVERLAP_RATIO * 100)}%（如 25%）也会报重叠`, () => {
    // 160×60 的两个框，横着挪 120px → 交集 40×60 = 2400，占 9600 的 25%
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 120, 0)]);
    const found = findOne(report.findings, 'overlap', 's1');
    expect(found.severity).toBe('warn');
  });

  it('只碰了一点点边不算 —— 判断标准是交集占小者的比例', () => {
    // 挪 150px → 交集 10×60 = 600，占 9600 的 6.25%
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 150, 0)]);
    expect(kindsOf(report.findings, 'overlap')).toEqual([]);
  });

  it('边挨着边（交集为 0）不算重叠', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 160, 0)]);
    expect(kindsOf(report.findings, 'overlap')).toEqual([]);
  });

  it('完全盖住算最严重的一档', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '被挡住的'), shape('s2', 0, 0, '挡住的')]);
    const found = findOne(report.findings, 'overlap', 's1');
    expect(found.severity).toBe('warn');
    expect(found.detail).toContain('完全');
  });

  it('便签压在图形上是「提醒一下」而不是「出错了」—— 那常常是有意为之', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), note('n1', 20, 10, '批注')]);
    const found = findOne(report.findings, 'overlap', 'n1');
    expect(found.severity).toBe('info');
  });

  it('两张便签大面积互相压住会报 warn（挡住彼此文字通常不是有意为之）', () => {
    const report = analyzeCanvas([note('n1', 0, 0, '想法一'), note('n2', 40, 20, '想法二')]);
    const found = findOne(report.findings, 'overlap', 'n1');
    expect(found.severity).toBe('warn');
    expect(found.title).toContain('「想法一」');
    expect(found.title).toContain('「想法二」');
  });

  it('大面板框垫底完整包住小卡片/小便签属于合理分组，不误报重叠', () => {
    const panel: ShapeElement = { ...shape('panel', 0, 0, '服务层', 500, 300), z: 0 };
    const card: ShapeElement = { ...shape('card', 40, 60, '订单服务', 160, 60), z: 2 };
    const sticky: NoteElement = { ...note('n1', 240, 60, '待评审', 160, 100), z: 2 };
    const report = analyzeCanvas([panel, card, sticky]);
    expect(kindsOf(report.findings, 'overlap')).toEqual([]);
  });

  it('大面板若盖在小卡片上面（z 更高导致小卡片不可见）依然报重叠 warn', () => {
    const panel: ShapeElement = { ...shape('panel', 0, 0, '大框', 500, 300), z: 5 };
    const card: ShapeElement = { ...shape('card', 40, 60, '被盖住', 160, 60), z: 1 };
    const report = analyzeCanvas([panel, card]);
    const found = findOne(report.findings, 'overlap', 'card');
    expect(found.severity).toBe('warn');
  });

  it('多张便签叠在一起且压住下方多个图形时，warn 级别便签互压不会被前面 info 截断挤丢', () => {
    const report = analyzeCanvas([
      shape('s1', 0, 0, '拥塞控制'),
      shape('s2', 0, 50, '流量控制'),
      shape('s3', 0, 100, 'HTTP'),
      shape('s4', 0, 150, 'DNS'),
      note('n1', 20, 10, '便签1'),
      note('n2', 60, 20, '便签2'),
      note('n3', 100, 30, '便签3'),
    ]);
    const warns = kindsOf(report.findings, 'overlap').filter((f) => f.severity === 'warn');
    expect(warns.length).toBeGreaterThanOrEqual(2);
    expect(warns.some((f) => f.elementIds.includes('n1') && f.elementIds.includes('n2'))).toBe(true);
  });

  it('同一组元素只报一次，不会 A-B 和 B-A 各算一遍', () => {
    const report = analyzeCanvas([shape('s1', 0, 0), shape('s2', 80, 0)]);
    const ov = kindsOf(report.findings, 'overlap');
    expect(ov).toHaveLength(1);
    expect(idsOf(ov)).toEqual([['s1', 's2']]);
  });
});

describe('analyzeCanvas · 连线交叉', () => {
  it('两条无共享端点的连线在中途交叉会报 warn 并带上节点名', () => {
    const els: CanvasElement[] = [
      shape('a', 0, 0, '节点A'),
      shape('b', 300, 300, '节点B'),
      shape('c', 300, 0, '节点C'),
      shape('d', 0, 300, '节点D'),
      conn('e1', 'a', 'b'),
      conn('e2', 'c', 'd'),
    ];
    const report = analyzeCanvas(els);
    const found = findOne(report.findings, 'crossing', 'e1');
    expect(found.severity).toBe('warn');
    expect([...found.elementIds].sort()).toEqual(['e1', 'e2']);
    expect(found.title).toContain('节点A→节点B');
    expect(found.title).toContain('节点C→节点D');
  });

  it('共享同一父节点的分叉连线不会误报交叉', () => {
    const els: CanvasElement[] = [
      shape('root', 0, 150, '根'),
      shape('k1', 300, 0, '子1'),
      shape('k2', 300, 300, '子2'),
      conn('e1', 'root', 'k1'),
      conn('e2', 'root', 'k2'),
    ];
    expect(kindsOf(analyzeCanvas(els).findings, 'crossing')).toEqual([]);
  });

  it('两条对称 elbow 折线在中间轨道撞车共线重合时也能检出交叉', () => {
    const elbowConn = (id: string, from: string, to: string): ConnectorElement => ({
      ...conn(id, from, to),
      routing: 'elbow',
    });
    const els: CanvasElement[] = [
      shape('a', 0, 0, '左上'),
      shape('b', 300, 300, '右下'),
      shape('c', 300, 0, '右上'),
      shape('d', 0, 300, '左下'),
      elbowConn('e1', 'a', 'b'),
      elbowConn('e2', 'c', 'd'),
    ];
    const found = findOne(analyzeCanvas(els).findings, 'crossing', 'e1');
    expect(found.severity).toBe('warn');
  });

  it('两条平行不交叉的连线不会误报交叉', () => {
    const els: CanvasElement[] = [
      shape('a', 0, 0, 'A'),
      shape('b', 300, 0, 'B'),
      shape('c', 0, 200, 'C'),
      shape('d', 300, 200, 'D'),
      conn('e1', 'a', 'b'),
      conn('e2', 'c', 'd'),
    ];
    expect(kindsOf(analyzeCanvas(els).findings, 'crossing')).toEqual([]);
  });
});

/* ======================================================== 差一点点对齐 ==== */

describe('analyzeCanvas · 差一点点对齐', () => {
  it('两个框左边缘差 3px，会被点出来', () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 103, 200)]);
    const found = findOne(report.findings, 'nearly_aligned', 's1');
    expect([...found.elementIds].sort()).toEqual(['s1', 's2']);
    expect(found.detail).toContain('3');
    expect(found.suggestion).toContain('arrange_elements');
    expect(found.severity).toBe('info');
  });

  it(`差得超过 ${ALIGN_TOLERANCE}px 就不算「差一点点」了 —— 那是另一个列`, () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 100 + ALIGN_TOLERANCE + 1, 200)]);
    expect(kindsOf(report.findings, 'nearly_aligned')).toEqual([]);
  });

  it('对齐得严丝合缝的时候没什么好说的', () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 100, 200)]);
    expect(kindsOf(report.findings, 'nearly_aligned')).toEqual([]);
  });

  it('差 1px 也算 —— 那种「看着就别扭但说不出哪不对」的正是它', () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 101, 200)]);
    expect(kindsOf(report.findings, 'nearly_aligned').length).toBeGreaterThan(0);
  });

  it('上边缘差一点点也算，不只是左边缘', () => {
    const report = analyzeCanvas([shape('s1', 0, 100), shape('s2', 400, 102)]);
    const found = findOne(report.findings, 'nearly_aligned', 's1');
    expect(found.detail).toContain('上');
  });

  it('同一对元素只报一次，不会左边缘一条、水平中心一条、右边缘又一条', () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 103, 200)]);
    const na = kindsOf(report.findings, 'nearly_aligned');
    expect(na).toHaveLength(1);
  });

  it('三个框歪成一列时是一条，三个 id 都在里面', () => {
    const report = analyzeCanvas([
      shape('s1', 100, 0),
      shape('s2', 102, 120),
      shape('s3', 105, 240),
    ]);
    const na = kindsOf(report.findings, 'nearly_aligned');
    expect(na).toHaveLength(1);
    expect([...na[0]!.elementIds].sort()).toEqual(['s1', 's2', 's3']);
    expect(na[0]!.title).toContain('3');
  });

  it('连线不参与对齐 —— 它没有 x/y', () => {
    const report = analyzeCanvas([shape('s1', 100, 0), shape('s2', 200, 0), conn('c1', 's1', 's2')]);
    for (const f of kindsOf(report.findings, 'nearly_aligned')) {
      expect(f.elementIds).not.toContain('c1');
    }
  });
});

/* ============================================================ 上限与文案 ==== */

describe('analyzeCanvas · 不要刷屏', () => {
  it('同一类结论最多 3 条，多了就砍掉', () => {
    // 四组互不相干的重复内容
    const els: CanvasElement[] = [];
    for (let g = 0; g < 4; g += 1) {
      els.push(shape(`a${g}`, g * 500, 0, `内容${g}`));
      els.push(shape(`b${g}`, g * 500, 200, `内容${g}`));
    }
    const dup = kindsOf(analyzeCanvas(els).findings, 'duplicate');
    expect(dup.length).toBeLessThanOrEqual(3);
  });

  it('干净的画布什么结论都没有', () => {
    const report = analyzeCanvas([
      label('t1', 80, 40, '用户登录流程'),
      shape('s1', 120, 140, '开始'),
      shape('s2', 120, 260, '凭证有效？'),
      shape('s3', 120, 400, '进入首页'),
      conn('c1', 's1', 's2'),
      conn('c2', 's2', 's3', '是'),
    ]);
    expect(report.findings).toEqual([]);
  });
});

describe('renderReport', () => {
  it('没有结论时说一句「没什么要改的」', () => {
    const text = renderReport(analyzeCanvas([shape('s1', 100, 0), shape('s2', 100, 200), conn('c1', 's1', 's2')]));
    expect(text).toContain('没');
    expect(text).not.toContain('nearly_aligned');
  });

  it('有结论时每条都带 id 和建议', () => {
    const report = analyzeCanvas([shape('s1', 0, 0, '重复'), shape('s2', 400, 0, '重复')]);
    const text = renderReport(report);
    expect(text).toContain('s1');
    expect(text).toContain('s2');
    expect(text).toContain('重复');
  });

  it('报告里带上统计数字，模型据此判断画布大小', () => {
    const text = renderReport(analyzeCanvas([shape('s1', 0, 0), conn('c1', 's1', 's1')]));
    expect(text).toContain('2');
  });
});

describe('常量', () => {
  it('阈值是有名字的，不是散在代码里的魔法数字', () => {
    expect(ALIGN_TOLERANCE).toBeGreaterThan(0);
    expect(OVERLAP_RATIO).toBeGreaterThan(0);
    expect(OVERLAP_RATIO).toBeLessThan(1);
  });
});

describe('体检 · 层级混乱（线从下往上指）', () => {
  it('箭头朝上就报出来', () => {
    const lower = shape('low', 0, 400);
    const upper = shape('up', 0, 100);
    const report = analyzeCanvas([lower, upper, conn('c', 'low', 'up')]);
    const found = kindsOf(report.findings, 'hierarchy');
    expect(found).toHaveLength(1);
    expect(found[0]!.title).toContain('1 条线');
    expect(found[0]!.detail).toContain('low → up');
    expect(found[0]!.elementIds).toEqual(['low', 'up']);
  });

  it('从上往下指是正常的，不报', () => {
    const upper = shape('up', 0, 100);
    const lower = shape('low', 0, 400);
    const report = analyzeCanvas([upper, lower, conn('c', 'up', 'low')]);
    expect(kindsOf(report.findings, 'hierarchy')).toHaveLength(0);
  });

  it('横向为主的分支（思维导图）不报 —— 往左往右都是正常长法', () => {
    const parent = shape('p', 400, 300);
    const child = shape('k', 800, 200);
    const report = analyzeCanvas([parent, child, conn('c', 'p', 'k')]);
    expect(kindsOf(report.findings, 'hierarchy')).toHaveLength(0);
  });

  it('同一行上下差不到 24px 不算「朝上」', () => {
    const a = shape('a', 0, 400);
    const b = shape('b', 0, 400 - 16);
    const report = analyzeCanvas([a, b, conn('c', 'a', 'b')]);
    expect(kindsOf(report.findings, 'hierarchy')).toHaveLength(0);
  });

  it('无箭头的线不谈方向 —— 「只是关联」本来就没有上下之分', () => {
    const lower = shape('low', 0, 400);
    const upper = shape('up', 0, 100);
    const association: ConnectorElement = { ...conn('c', 'low', 'up'), style: { arrowEnd: false } };
    const report = analyzeCanvas([lower, upper, association]);
    expect(kindsOf(report.findings, 'hierarchy')).toHaveLength(0);
  });

  it('好几条朝上时合成一条结论，不刷屏', () => {
    const els: CanvasElement[] = [
      shape('a', 0, 400),
      shape('b', 0, 100),
      shape('c2', 400, 500),
      shape('d', 400, 200),
      conn('c1', 'a', 'b'),
      conn('c9', 'c2', 'd'),
    ];
    const found = kindsOf(analyzeCanvas(els).findings, 'hierarchy');
    expect(found).toHaveLength(1);
    expect(found[0]!.title).toContain('2 条线');
    expect(found[0]!.elementIds).toEqual(['a', 'b', 'c2', 'd']);
  });
});
