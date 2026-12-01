import { describe, expect, it } from 'vitest';

import type { CanvasElement, ConnectorElement, NoteElement, ShapeElement, TextElement } from '../types/canvas';
import {
  POLISH_ROW_GAP,
  SIMILAR_RATIO,
  TIDY_CLUSTER_GAP,
  TIDY_GAP_Y,
  connectorAnchors,
  planPolish,
  planTidy,
} from './tidy';

const meta = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

function shape(id: string, x: number, y: number, z = 1, text = '形状'): ShapeElement {
  return {
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 160,
    height: 60,
    rotation: 0,
    text,
    z,
    style: {},
    meta,
  };
}

function note(id: string, x: number, y: number, z = 1, text = '便签'): NoteElement {
  return { id, type: 'note', x, y, width: 200, height: 120, rotation: 0, text, z, style: {}, meta };
}

function text(id: string, x: number, y: number, z = 1, content = '标题'): TextElement {
  return { id, type: 'text', x, y, width: 320, height: 44, rotation: 0, text: content, z, style: {}, meta };
}

function connector(id: string, from: string, to: string, z = 1): ConnectorElement {
  return {
    id,
    type: 'connector',
    from: { kind: 'element', elementId: from, anchor: 'bottom' },
    to: { kind: 'element', elementId: to, anchor: 'top' },
    routing: 'orthogonal',
    label: '',
    z,
    style: {},
    meta,
  };
}

/** 任意两个盒子的矩形是否相交（只判重叠，不算贴边）。 */
function overlaps(elements: readonly CanvasElement[]): string[] {
  const hits: string[] = [];
  for (let i = 0; i < elements.length; i += 1) {
    for (let j = i + 1; j < elements.length; j += 1) {
      const a = elements[i] as CanvasElement & { x: number; y: number; width: number; height: number };
      const b = elements[j] as CanvasElement & { x: number; y: number; width: number; height: number };
      const sep = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      if (!sep) hits.push(`${a.id}/${b.id}`);
    }
  }
  return hits;
}

function applyMoves(elements: readonly CanvasElement[], moves: { id: string; x: number; y: number }[]): CanvasElement[] {
  const byId = new Map(moves.map((move) => [move.id, move]));
  return elements.map((el) => {
    const move = byId.get(el.id);
    return move === undefined ? el : { ...el, x: move.x, y: move.y };
  });
}

describe('planTidy · 分组', () => {
  it('空画布什么都不做', () => {
    expect(planTidy([])).toEqual({ moves: [], clusters: [], anchors: [] });
  });

  it('只有一个元素且已经在原点 —— 不用动', () => {
    const plan = planTidy([shape('a', 0, 0)]);
    expect(plan.moves).toEqual([]);
    expect(plan.clusters).toHaveLength(1);
  });

  it('高的元素不会让下一层压上来（层距按真实高度算）', () => {
    // 便签 120 高、形状 60 高。层距以前写死 60，第二层会直接压在便签身上。
    const els = [note('n1', 0, 0, 1, '第一步'), shape('s1', 300, 300, 2, '第二步'), connector('c', 'n1', 's1')];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves).filter((el) => el.type !== 'connector');
    expect(overlaps(after)).toEqual([]);
  });

  it('连线连着的两个元素归到一伙', () => {
    const els = [shape('a', 0, 0), shape('b', 600, 400), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.ids.sort()).toEqual(['a', 'b']);
  });

  it('文字相似的两张便签归到一伙 —— 这就是「相同的信息放在一块」', () => {
    const els = [
      note('n1', 0, 0, 1, '连续失败 3 次锁定账号'),
      note('n2', 900, 700, 2, '连续失败 5 次锁定账号'),
    ];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(1);
  });

  it('完全不同的两段文字分开放', () => {
    const els = [
      shape('a', 0, 0, 1, '开始'),
      shape('b', 0, 300, 2, '阿里云服务器'),
    ];
    const plan = planTidy(els);
    expect(plan.clusters).toHaveLength(2);
  });

  it('类型不同就算文字一样也不并到一伙 —— 便签和矩形是两种东西', () => {
    const els = [shape('a', 0, 0), note('b', 500, 500), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    // 有连线，所以是一伙（连线优先于类型）
    expect(plan.clusters).toHaveLength(1);
    const loose = planTidy([shape('a', 0, 0), note('b', 500, 500)]);
    expect(loose.clusters).toHaveLength(2);
  });

  it('组按最小 z 排 —— 用户叠放的顺序有点含义，别打乱', () => {
    const els = [shape('late', 0, 0, 9, '乙'), shape('early', 0, 40, 1, '甲')];
    const plan = planTidy(els);
    expect(plan.clusters[0]?.ids).toEqual(['early']);
  });

  it('连线不产生位移 —— 它没有自己的坐标', () => {
    const els = [shape('a', 0, 0), shape('b', 0, 200), connector('c', 'a', 'b')];
    const plan = planTidy(els);
    expect(plan.moves.map((move) => move.id)).not.toContain('c');
  });
});

describe('planTidy · 排版', () => {
  it('整理完元素之间不重叠', () => {
    const els = [
      shape('a', 0, 0),
      shape('b', 30, 20),
      shape('c', 10, 40),
      note('d', 0, 0),
      text('e', 500, 500),
    ];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves).filter((el) => el.type !== 'connector');
    expect(overlaps(after)).toEqual([]);
  });

  it('组与组的竖直距离比组内行距大一档 —— 才看得出是两回事', () => {
    const els = [shape('a', 0, 0, 1, '开始'), shape('b', 0, 100, 2, '完全不同的另一件事')];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves);
    const first = after.find((el) => el.id === 'a') as ShapeElement;
    const second = after.find((el) => el.id === 'b') as ShapeElement;
    const gap = second.y - (first.y + first.height);
    expect(gap).toBeGreaterThan(TIDY_GAP_Y);
    expect(gap).toBeGreaterThanOrEqual(TIDY_CLUSTER_GAP - 1);
  });

  it('各组左边对齐 —— 一列一列看着才整齐', () => {
    const els = [shape('a', 0, 0, 1, '开始'), shape('b', 40, 300, 2, '另一件事')];
    const plan = planTidy(els);
    const after = applyMoves(els, plan.moves);
    expect((after.find((el) => el.id === 'a') as ShapeElement).x).toBe(
      (after.find((el) => el.id === 'b') as ShapeElement).x,
    );
  });

  it('位置都是整数 —— 半像素的字会发虚', () => {
    const plan = planTidy([shape('a', 3.7, 4.2), note('b', 8.9, 9.1)]);
    for (const move of plan.moves) {
      expect(Number.isInteger(move.x)).toBe(true);
      expect(Number.isInteger(move.y)).toBe(true);
    }
  });

  it('只移动真的需要动的 —— 每点一次都写一批空记录会灌满撤销栈', () => {
    const els = [shape('a', 0, 0)];
    const once = planTidy(els);
    const twice = planTidy(applyMoves(els, once.moves));
    expect(twice.moves).toEqual([]);
  });

  it('同样的输入永远同样的结果', () => {
    const els = [shape('a', 0, 0), shape('b', 500, 30, 2, '乙'), note('c', 10, 10)];
    expect(planTidy(els)).toEqual(planTidy(els));
  });

  it('一伙很多元素时按网格排，不会排成一行', () => {
    const els = ['a', 'b', 'c', 'd', 'e'].map((id, index) => shape(id, index * 10, index * 10, index, `同一类 ${id}`));
    const plan = planTidy(els, { columns: 3 });
    const after = applyMoves(els, plan.moves) as ShapeElement[];
    const rows = new Set(after.map((el) => el.y));
    expect(rows.size).toBeGreaterThan(1);
  });

  it('标签说得清是几个什么东西', () => {
    const plan = planTidy([note('n1', 0, 0), note('n2', 400, 400)]);
    expect(plan.clusters[0]?.label).toContain('便签');
  });
});

describe('planTidy · 常量', () => {
  it('相似度阈值不该低到「随便两句话都算像」', () => {
    expect(SIMILAR_RATIO).toBeGreaterThan(0.2);
    expect(SIMILAR_RATIO).toBeLessThan(0.6);
  });
});
describe('planTidy · 有连线的图排成一列，顺序照旧', () => {
  /** 整理之后这个元素会在哪：有 move 用 move，已经到位就用原位（不写空记录）。 */
  const after = (plan: ReturnType<typeof planTidy>, el: { id: string; x: number; y: number }) => {
    const move = plan.moves.find((item) => item.id === el.id);
    return move === undefined ? { x: el.x, y: el.y } : { x: move.x, y: move.y };
  };

  it('一条链排成竖着的一列（同 x，y 递增）', () => {
    const a = shape('a', 400, 100);
    const b = shape('b', 120, 380);
    const c = shape('c', 700, 640);
    const plan = planTidy([a, b, c, connector('c1', 'a', 'b'), connector('c2', 'b', 'c')]);
    const pa = after(plan, a);
    const pb = after(plan, b);
    const pc = after(plan, c);
    expect(pa.x).toBe(pb.x);
    expect(pb.x).toBe(pc.x);
    expect(pa.y).toBeLessThan(pb.y);
    expect(pb.y).toBeLessThan(pc.y);
  });

  it('箭头的方向决定上下：被指向的那个排在下面', () => {
    const first = shape('first', 0, 400);
    const second = shape('second', 0, 20);
    const plan = planTidy([first, second, connector('c1', 'first', 'second')]);
    expect(after(plan, second).y).toBeGreaterThan(after(plan, first).y);
  });

  it('分叉的同一层横向排开，不是全塞进一列', () => {
    const root = shape('r', 0, 0);
    const left = shape('l', 400, 500);
    const right = shape('x', 800, 30);
    const plan = planTidy([root, left, right, connector('c1', 'r', 'l'), connector('c2', 'r', 'x')]);
    expect(after(plan, left).y).toBe(after(plan, right).y);
    expect(after(plan, left).x).not.toBe(after(plan, right).x);
  });

  it('有回边（重试回路）时不会把整条链翻过来', () => {
    const a = shape('a', 300, 500);
    const b = shape('b', 300, 40);
    const c = shape('c', 300, 900);
    const plan = planTidy([a, b, c, connector('c1', 'a', 'b'), connector('c2', 'b', 'c'), connector('c3', 'c', 'a')]);
    expect(after(plan, a).y).toBeLessThan(after(plan, b).y);
    expect(after(plan, b).y).toBeLessThan(after(plan, c).y);
  });

  it('宽度不一样的元素居中对齐', () => {
    const wide = shape('wide', 50, 10);
    wide.width = 300;
    const narrow = shape('narrow', 400, 300);
    const plan = planTidy([wide, narrow, connector('c1', 'wide', 'narrow')]);
    const pw = after(plan, wide);
    const pn = after(plan, narrow);
    // 两者的中线对齐
    expect(pw.x + 150).toBe(pn.x + 80);
  });

  it('没连线的便签墙还是按网格铺，不排成一列', () => {
    const notes = [note('n1', 0, 0), note('n2', 300, 0), note('n3', 0, 300), note('n4', 300, 300)];
    const plan = planTidy(notes);
    const ys = new Set(plan.moves.map((move) => move.y));
    expect(ys.size).toBeGreaterThan(1);
  });
});

describe('planTidy · 去交叉（重心法）', () => {
  const after = (plan: ReturnType<typeof planTidy>, el: { id: string; x: number; y: number }) => {
    const move = plan.moves.find((item) => item.id === el.id);
    return move === undefined ? { x: el.x, y: el.y } : { x: move.x, y: move.y };
  };

  it('跨多层的边不会把同层挤乱（虚拟节点参与排序）', () => {
    const a = shape('a', 0, 0);
    const b = shape('b', 0, 200);
    const c = shape('c', 0, 400);
    const far = shape('far', 600, 0);
    // a 直接连到 c（跨两层），同时 a→b→c 是主干
    const plan = planTidy([a, b, c, far, connector('c1', 'a', 'b'), connector('c2', 'b', 'c'), connector('c3', 'a', 'c')]);
    const pa = after(plan, a);
    const pb = after(plan, b);
    const pc = after(plan, c);
    expect(pa.y).toBeLessThan(pb.y);
    expect(pb.y).toBeLessThan(pc.y);
  });

  it('同一层里节点不重叠', () => {
    const root = shape('r', 0, 0);
    const kids = [shape('k1', 0, 400), shape('k2', 300, 400), shape('k3', 600, 400)];
    const plan = planTidy([root, ...kids, ...kids.map((kid, i) => connector(`c${i}`, 'r', kid.id))]);
    const xs = kids.map((kid) => after(plan, kid).x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(150);
    const ys = kids.map((kid) => after(plan, kid).y);
    expect(new Set(ys).size).toBe(1);
  });
});

describe('planTidy · 往回指的边绕外侧', () => {
  it('回边的两头都选左边，让它绕到整列外面上去', () => {
    const a = shape('a', 0, 0);
    const b = shape('b', 0, 300);
    const c = shape('c', 0, 600);
    // c → a 是回边（目标在上）
    const plan = planTidy([a, b, c, connector('c1', 'a', 'b'), connector('c2', 'b', 'c'), connector('c3', 'c', 'a')]);
    const back = plan.anchors.find((anchor) => anchor.id === 'c3');
    expect(back?.from).toMatchObject({ anchor: 'left' });
    expect(back?.to).toMatchObject({ anchor: 'left' });
    // 主干那条照常「下边出、上边进」，不该被推到左边
    const forward = plan.anchors.find((anchor) => anchor.id === 'c1');
    expect(forward?.from).toMatchObject({ anchor: 'bottom' });
    expect(forward?.to).toMatchObject({ anchor: 'top' });
  });

  it('回边也顺手改成直角折线', () => {
    const a = shape('a', 0, 0);
    const b = shape('b', 0, 600);
    const plan = planTidy([a, b, connector('c1', 'a', 'b'), connector('c2', 'b', 'a')]);
    expect(plan.anchors.find((anchor) => anchor.id === 'c2')?.routing).toBe('elbow');
  });
});

describe('planTidy · 标题跟着它那张图走', () => {
  it('大字号标题被摆到所属那张图的上方，而不是单独一列', () => {
    const title = text('title', 900, 1200);
    title.style = { fontSize: 40 };
    const a = shape('a', 0, 0);
    const b = shape('b', 0, 200);
    const plan = planTidy([title, a, b, connector('c1', 'a', 'b')]);
    const move = plan.moves.find((item) => item.id === 'title')!;
    const aMove = plan.moves.find((item) => item.id === 'a');
    const ay = aMove === undefined ? 0 : aMove.y;
    expect(move.y).toBeLessThan(ay);
    expect(plan.clusters[0]!.ids).toContain('title');
  });

  it('小字号便签不会被当成标题', () => {
    const note1 = note('n1', 0, 0);
    const a = shape('a', 0, 300);
    const plan = planTidy([note1, a, connector('c1', 'a', 'a')]);
    expect(plan.clusters.some((cluster) => cluster.ids.includes('n1'))).toBe(true);
  });
});

describe('planPolish · 把框摆成整齐的网格', () => {
  it('同一行里 y 差一点的会被拉平到同一行', () => {
    const plan = planPolish([shape('a', 0, 100), shape('b', 240, 112)]);
    const a = plan.moves.find((m) => m.id === 'a');
    const b = plan.moves.find((m) => m.id === 'b');
    expect((a?.y ?? 100)).toBe(b?.y ?? 100);
  });

  it('行距统一：两行的间距就是 POLISH_ROW_GAP', () => {
    const plan = planPolish([shape('a', 0, 0), shape('b', 0, 200)]);
    const at = new Map(plan.moves.map((m) => [m.id, m]));
    const aY = at.get('a')?.y ?? 0;
    expect(at.get('b')!.y - aY).toBe(60 + POLISH_ROW_GAP);
  });

  it('压在一起的会被推开', () => {
    const plan = planPolish([shape('a', 0, 0), shape('b', 10, 10)]);
    expect(plan.moves.length).toBeGreaterThan(0);
  });

  it('空画布不炸', () => {
    expect(planPolish([]).moves).toHaveLength(0);
  });
});

describe('connectorAnchors · 往回指的边', () => {
  it('回边从起点左侧出去、从目标的上方正中间进去', () => {
    const from = shape('lower', 0, 400);
    const to = shape('upper', 0, 100);
    const edge = connector('back', 'lower', 'upper');
    const anchors = connectorAnchors([from, to, edge], new Map());
    const back = anchors.find((a) => a.id === 'back');
    expect(back?.from).toMatchObject({ kind: 'element', elementId: 'lower', anchor: 'left' });
    // 从右边中点进会斜着扎在框角上；顶边中点才是「绕上去然后下来」的正解。
    expect(back?.to).toMatchObject({ kind: 'element', elementId: 'upper', anchor: 'top' });
  });
});
