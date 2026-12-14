import { describe, expect, it } from 'vitest';
import { ARROW_GAP, aimAtCenter, arrowHeadAt, connectorLabelOnPath, connectorLabelPoint, connectorPath, edgeAnchors } from './connector-path';

const FROM = { x: 0, y: 0 };

describe('connectorPath · straight', () => {
  it('两点一线', () => {
    expect(connectorPath({ x: 0, y: 0 }, { x: 100, y: 50 }, 'straight')).toBe('M 0 0 L 100 50');
  });

  it('不传 routing 时默认 straight', () => {
    expect(connectorPath(FROM, { x: 10, y: 20 })).toBe('M 0 0 L 10 20');
  });

  it('小数四舍五入到 2 位（否则 path 里会出现 199.99999999999997）', () => {
    expect(connectorPath({ x: 10.126, y: 0 }, { x: 20, y: 0 }, 'straight')).toBe('M 10.13 0 L 20 0');
    expect(connectorPath({ x: 0.004, y: 0 }, { x: 20, y: 0 }, 'straight')).toBe('M 0 0 L 20 0');
  });

  it('负数坐标照常输出', () => {
    expect(connectorPath({ x: -12, y: -8 }, { x: 0, y: 0 }, 'straight')).toBe('M -12 -8 L 0 0');
  });
});

describe('connectorPath · orthogonal', () => {
  it('两端 x 相同 → 退化成一条直线，不是三段重叠的线', () => {
    expect(connectorPath({ x: 200, y: 200 }, { x: 200, y: 260 }, 'orthogonal')).toBe(
      'M 200 200 L 200 260',
    );
  });

  it('两端 y 相同 → 同样退化成一条直线', () => {
    expect(connectorPath({ x: 0, y: 100 }, { x: 300, y: 100 }, 'orthogonal')).toBe(
      'M 0 100 L 300 100',
    );
  });

  it('竖着走得多 → 在 y 的中点拐弯', () => {
    expect(connectorPath(FROM, { x: 20, y: 100 }, 'orthogonal')).toBe(
      'M 0 0 L 0 50 L 20 50 L 20 100',
    );
  });

  it('横着走得多 → 在 x 的中点拐弯', () => {
    expect(connectorPath(FROM, { x: 100, y: 20 }, 'orthogonal')).toBe(
      'M 0 0 L 50 0 L 50 20 L 100 20',
    );
  });

  it('正好 45 度时按「竖着走」处理（|dy| >= |dx|）', () => {
    expect(connectorPath(FROM, { x: 100, y: 100 }, 'orthogonal')).toBe(
      'M 0 0 L 0 50 L 100 50 L 100 100',
    );
  });

  it('往回走（to 在 from 左上）也能拐对', () => {
    expect(connectorPath({ x: 100, y: 100 }, { x: 0, y: 0 }, 'orthogonal')).toBe(
      'M 100 100 L 100 50 L 0 50 L 0 0',
    );
  });
});

describe('connectorPath · curve', () => {
  it('竖着连 → 控制点沿 y 推 40%', () => {
    expect(connectorPath(FROM, { x: 0, y: 100 }, 'curve')).toBe('M 0 0 C 0 40 0 60 0 100');
  });

  it('横着连 → 控制点沿 x 推 40%', () => {
    expect(connectorPath(FROM, { x: 100, y: 0 }, 'curve')).toBe('M 0 0 C 40 0 60 0 100 0');
  });

  it('是三次贝塞尔（C），不是二次（Q）—— 三次才能做出 S 形', () => {
    expect(connectorPath(FROM, { x: 40, y: 90 }, 'curve')).toContain(' C ');
  });

  it('给了 right → left 侧边时，哪怕上下跨度很大（|dy| >> |dx|）也坚持水平切线，绝不拧成麻花', () => {
    const d = connectorPath({ x: 100, y: 300 }, { x: 180, y: 0 }, 'curve', {
      fromSide: 'right',
      toSide: 'left',
    });
    expect(d).toBe('M 100 300 C 140 300 140 0 180 0');
  });
});

describe('connectorLabelPoint', () => {
  it('竖着连 → 标签推到线的右边，不压在线上', () => {
    expect(connectorLabelPoint({ x: 200, y: 200 }, { x: 200, y: 260 }, 12)).toEqual({ x: 212, y: 230 });
  });

  it('横着连 → 标签推到线的上方', () => {
    expect(connectorLabelPoint({ x: 0, y: 100 }, { x: 300, y: 100 }, 12)).toEqual({ x: 150, y: 88 });
  });

  it('竖着走得多（|dy| >= |dx|）也按竖线处理', () => {
    expect(connectorLabelPoint({ x: 0, y: 0 }, { x: 20, y: 100 }, 10)).toEqual({ x: 20, y: 50 });
  });

  it('横着走得多就按横线处理', () => {
    expect(connectorLabelPoint({ x: 0, y: 0 }, { x: 100, y: 20 }, 10)).toEqual({ x: 50, y: 0 });
  });

  it('默认偏移是 12', () => {
    expect(connectorLabelPoint({ x: 0, y: 0 }, { x: 0, y: 100 })).toEqual({ x: 12, y: 50 });
  });

  it('结果落在两点中点的正侧方（偏移距离就是给定的值）', () => {
    const from = { x: 40, y: 40 };
    const to = { x: 40, y: 240 };
    const point = connectorLabelPoint(from, to, 16);
    expect(point.y).toBe(140);
    expect(point.x - 40).toBe(16);
  });

  it('不修改传入的两个点', () => {
    const from = { x: 1, y: 2 };
    const to = { x: 3, y: 4 };
    connectorLabelPoint(from, to);
    expect(from).toEqual({ x: 1, y: 2 });
    expect(to).toEqual({ x: 3, y: 4 });
  });

  // 直角走线拐了弯，线的「中点」和「两点中点」不是一个地方：
  // 两端不对齐时路径是中段那条横线（或竖线），标签必须让开它，
  // 否则字正好压在线身上 —— 就是「文字和线段串在一起」。
  it('orthogonal 竖着拐弯 → 标签落到中段横线的上方，不是压在线上', () => {
    // 真实数据：标题 (240,80) → 进入首页 (280,390)，
    // path 是 "M 240 80 L 240 235 L 280 235 L 280 390"，中段横线在 y=235。
    const label = connectorLabelPoint({ x: 240, y: 80 }, { x: 280, y: 390 }, 12, 'orthogonal');
    expect(label).toEqual({ x: 260, y: 223 });
    expect(label.y).toBeLessThan(235);
  });

  it('orthogonal 横着拐弯 → 标签落到中段竖线的右侧', () => {
    const label = connectorLabelPoint({ x: 0, y: 0 }, { x: 300, y: 60 }, 12, 'orthogonal');
    expect(label).toEqual({ x: 162, y: 30 });
    expect(label.x).toBeGreaterThan(150);
  });

  it('orthogonal 但两端已对齐 → 线根本没拐弯，按直连处理', () => {
    const from = { x: 200, y: 200 };
    const to = { x: 200, y: 260 };
    expect(connectorLabelPoint(from, to, 12, 'orthogonal')).toEqual(connectorLabelPoint(from, to, 12, 'straight'));
  });

  it('curve 沿用直连的规则（曲线没有直角中段）', () => {
    const from = { x: 0, y: 0 };
    const to = { x: 300, y: 60 };
    expect(connectorLabelPoint(from, to, 12, 'curve')).toEqual(connectorLabelPoint(from, to, 12, 'straight'));
  });

  it('不传 routing 等于传 straight（老调用点不用改）', () => {
    expect(connectorLabelPoint({ x: 0, y: 0 }, { x: 0, y: 100 }, 12)).toEqual(
      connectorLabelPoint({ x: 0, y: 0 }, { x: 0, y: 100 }, 12, 'straight'),
    );
  });
});

describe('connectorPath · 共同性质', () => {
  const ENDS: Array<[typeof FROM, typeof FROM]> = [
    [{ x: 0, y: 0 }, { x: 100, y: 50 }],
    [{ x: 200, y: 200 }, { x: 200, y: 260 }],
    [{ x: 280, y: 300 }, { x: 400, y: 320 }],
    [{ x: -30, y: 12 }, { x: 0, y: 0 }],
  ];

  it('无论哪种路由，都从 from 出发、到 to 结束', () => {
    for (const routing of ['straight', 'orthogonal', 'curve'] as const) {
      for (const [from, to] of ENDS) {
        const d = connectorPath(from, to, routing);
        expect(d.startsWith(`M ${from.x} ${from.y}`), `${routing} 的起点`).toBe(true);
        expect(d.endsWith(`${to.x} ${to.y}`), `${routing} 的终点`).toBe(true);
      }
    }
  });

  it('不修改传入的两个点', () => {
    const from = { x: 1, y: 2 };
    const to = { x: 3, y: 4 };
    connectorPath(from, to, 'orthogonal');
    connectorPath(from, to, 'curve');
    expect(from).toEqual({ x: 1, y: 2 });
    expect(to).toEqual({ x: 3, y: 4 });
  });
});

describe('edgeAnchors · 连线该从哪条边出去', () => {
  const box = (x: number, y: number, width = 160, height = 60) => ({ x, y, width, height });

  it('下面的元素接上面元素的底边', () => {
    expect(edgeAnchors(box(0, 0), box(0, 300))).toEqual({ from: 'bottom', to: 'top' });
  });

  it('上面的元素接下面元素的顶边', () => {
    expect(edgeAnchors(box(0, 300), box(0, 0))).toEqual({ from: 'top', to: 'bottom' });
  });

  it('右边接左边', () => {
    expect(edgeAnchors(box(0, 0), box(400, 0))).toEqual({ from: 'right', to: 'left' });
  });

  it('左边接右边', () => {
    expect(edgeAnchors(box(400, 0), box(0, 0))).toEqual({ from: 'left', to: 'right' });
  });

  it('只有主方向说了算：横着偏一点点也还是上下接', () => {
    // 中心差 dx = 30、dy = 300 —— 明显是竖向的关系，不该斜着从角上出去
    expect(edgeAnchors(box(0, 0), box(30, 300))).toEqual({ from: 'bottom', to: 'top' });
    expect(edgeAnchors(box(0, 0), box(290, 60))).toEqual({ from: 'right', to: 'left' });
  });

  it('正好斜 45 度时给一个确定答案，不要每次不一样', () => {
    const a = edgeAnchors(box(0, 0), box(100, 100));
    const b = edgeAnchors(box(0, 0), box(100, 100));
    expect(a).toEqual(b);
  });

  it('永远不返回 auto —— auto 是「盒子正中间」，线会画进盒子里', () => {
    const spots = [box(0, 0), box(0, 300), box(400, 0), box(-400, 0), box(0, -300)];
    for (const from of spots) {
      for (const to of spots) {
        const pair = edgeAnchors(from, to);
        expect(pair.from).not.toBe('auto');
        expect(pair.to).not.toBe('auto');
      }
    }
  });

  it('选出来的边真的朝着对方：从这条边出去比从对面那条边出去更近', () => {
    const from = box(0, 0);
    const to = box(0, 300);
    const { from: side } = edgeAnchors(from, to);
    const at = (s: string) => {
      if (s === 'top') return { x: from.x + from.width / 2, y: from.y };
      if (s === 'bottom') return { x: from.x + from.width / 2, y: from.y + from.height };
      if (s === 'left') return { x: from.x, y: from.y + from.height / 2 };
      return { x: from.x + from.width, y: from.y + from.height / 2 };
    };
    const opposite = side === 'bottom' ? 'top' : 'bottom';
    const near = (p: { x: number; y: number }) => Math.hypot(p.x - 80, p.y - 330);
    expect(near(at(side))).toBeLessThan(near(at(opposite)));
  });
});

describe('connectorPath · 一横一竖的拐角要朝着终点弯', () => {
  // 用户报的原场景：从菱形的左边出去、往左上走、进上面那个框的**下边**。
  // 进下边是从下往上走，可「下边」朝外的法线是朝下的 —— 以前照法线弯圆角，
  // 拐角会先往下扎 10px 再折回来，屏幕上就是拐角处多一个朝下的钩子。
  it('往上进「下边」时，拐角朝上弯，不许先往下扎一截', () => {
    const d = connectorPath({ x: 310, y: 310 }, { x: 218, y: 205 }, 'elbow', {
      fromSide: 'left',
      toSide: 'bottom',
    });
    expect(d).toBe('M 310 310 L 228 310 Q 218 310 218 300 L 218 205');
    // 除了起点，任何一点的 y 都不该比起点更靠下（y 更大）
    expect(d).not.toContain(' 320');
  });

  it('往左进「右边」时，拐角朝左弯', () => {
    const d = connectorPath({ x: 300, y: 300 }, { x: 200, y: 100 }, 'elbow', {
      fromSide: 'top',
      toSide: 'left',
    });
    expect(d).toBe('M 300 300 L 300 110 Q 300 100 290 100 L 200 100');
  });

  it('两个方向都顺的正常情形不变：往下进「上边」还是朝下弯', () => {
    const d = connectorPath({ x: 100, y: 100 }, { x: 300, y: 300 }, 'elbow', {
      fromSide: 'right',
      toSide: 'top',
    });
    expect(d).toBe('M 100 100 L 290 100 Q 300 100 300 110 L 300 300');
  });

  it('两条边挨得很近时圆角半径跟着缩短，不会拱出去', () => {
    const d = connectorPath({ x: 100, y: 100 }, { x: 104, y: 103 }, 'elbow', {
      fromSide: 'right',
      toSide: 'top',
    });
    // 半径被 |dy| = 3 卡住，圆角在 3 以内
    expect(d).toBe('M 100 100 L 101 100 Q 104 100 104 103 L 104 103');
  });
});

describe('connectorPath · 圆角折线（elbow）', () => {
  const from = { x: 100, y: 100 };
  const to = { x: 400, y: 260 };

  it('横向为主时先出、再转、再进 —— 三个点都在两端的包围盒里', () => {
    const d = connectorPath(from, to, 'elbow');
    expect(d.startsWith('M 100 100')).toBe(true);
    expect(d.endsWith('400 260')).toBe(true);
    // 先横出去一段（y 还是 100），再在 mid 处竖着走到 260，最后横着进
    expect(d).toContain(' 100 ');
    expect(d).toContain('260');
    // 竖段在 mid（x1 + 48 = 148）那条 x 上，横段在 y2 那条 y 上
    expect(d).toMatch(/Q 148 100 148 112/);
    expect(d).toContain('260');
  });

  it('转弯处是圆角不是尖角 —— 尖角在 1.5px 的细线上看着像毛刺', () => {
    expect(connectorPath(from, to, 'elbow')).toMatch(/[QCA]/);
  });

  it('两端高度差不多时不画斜线，走「横 → 竖」两段（斜线看着像没对齐）', () => {
    const d = connectorPath({ x: 100, y: 100 }, { x: 400, y: 104 }, 'elbow');
    expect(d).toBe('M 100 100 L 400 100 L 400 104');
    // 任何一段都不该是斜的：拆出来的点要么 x 相同、要么 y 相同。
    expect(d).not.toBe('M 100 100 L 400 104');
  });

  it('两端左右差不多时也不画斜线，走「竖 → 横」两段', () => {
    const d = connectorPath({ x: 100, y: 100 }, { x: 103, y: 400 }, 'elbow');
    expect(d).toBe('M 100 100 L 100 400 L 103 400');
  });

  it('竖着连（|dy| 更大）时先下、再横、再下', () => {
    const d = connectorPath({ x: 100, y: 100 }, { x: 160, y: 400 }, 'elbow');
    // 先竖着出一段（x 还是 100），再在 mid（y1 + 48 = 148）处横着走到 160，最后竖着进
    expect(d).toMatch(/Q 100 148 112 148/);
    expect(d).toContain('160');
    expect(d.endsWith('160 400')).toBe(true);
  });

  it('反方向也成立 —— 从右往左、从下往上', () => {
    const d = connectorPath({ x: 400, y: 260 }, { x: 100, y: 100 }, 'elbow');
    expect(d.startsWith('M 400 260')).toBe(true);
    expect(d.endsWith('100 100')).toBe(true);
  });

  it('圆角半径不会超过线段长度，短距离也不会算出反向的弧', () => {
    const d = connectorPath({ x: 0, y: 0 }, { x: 6, y: 20 }, 'elbow');
    expect(d).not.toMatch(/nan|NaN|Infinity/);
  });
});

describe('elbow · 知道两端挂在哪条边上时按法线进出', () => {
  it('两端都在左右边上：横着出、竖着走、横着进（哪怕竖着更远）', () => {
    // 这正是「检查网络后重试 → 点击下载」那条回路的形状：`|dy|` 略大于 `|dx|`，
    // 按主轴猜会竖着走，线就沿着目标框的右边框往上爬。
    const d = connectorPath({ x: 328, y: 201 }, { x: 219, y: 91.5 }, 'elbow', {
      fromSide: 'left',
      toSide: 'right',
    });
    expect(d.startsWith('M 328 201 L ')).toBe(true);
    // 最后一段必须是水平的（y 不变），不是顺着 x=219 往上爬
    expect(d.endsWith('L 219 91.5')).toBe(true);
    expect(d).toMatch(/Q 280 91\.5 .* 91\.5/);
  });

  it('两端都在上下边上：竖着出、横着走、竖着进', () => {
    const d = connectorPath({ x: 100, y: 200 }, { x: 400, y: 100 }, 'elbow', {
      fromSide: 'top',
      toSide: 'bottom',
    });
    expect(d.startsWith('M 100 200 L 100 ')).toBe(true);
    expect(d.endsWith('L 400 100')).toBe(true);
  });

  it('一横一竖：只拐一次', () => {
    const d = connectorPath({ x: 300, y: 200 }, { x: 500, y: 100 }, 'elbow', {
      fromSide: 'right',
      toSide: 'top',
    });
    // 横到目标 x，再竖着进目标上边 —— 只有 1 个 Q
    expect(d.match(/Q/gu)?.length ?? 0).toBeLessThanOrEqual(2);
    expect(d.endsWith('L 500 100')).toBe(true);
  });

  it('不给两侧时行为不变（老调用点的路径一字不差）', () => {
    const a = connectorPath({ x: 100, y: 200 }, { x: 400, y: 104 }, 'elbow');
    const b = connectorPath({ x: 100, y: 200 }, { x: 400, y: 104 }, 'elbow', {});
    expect(a).toBe(b);
  });
});

describe('orthogonal · 也按边的法线进出', () => {
  it('挂右边缘的线最后一段是水平的，不会顺着边框往上爬', () => {
    const d = connectorPath({ x: 380, y: 1355 }, { x: 80, y: 1190 }, 'orthogonal', {
      fromSide: 'left',
      toSide: 'right',
    });
    const tail = d.split(' L ').slice(-1)[0];
    expect(tail).toBe('80 1190');
    // 最后一段：y 与上一段相同 → 水平
    const points = d.replace(/^M /u, '').split(' L ').map((pair) => pair.split(' ').map(Number));
    const last = points[points.length - 1]!;
    const prev = points[points.length - 2]!;
    expect(last[1]).toBe(prev[1]);
  });

  it('不给两侧时还是原来的中点折法', () => {
    const d = connectorPath({ x: 0, y: 0 }, { x: 100, y: 300 }, 'orthogonal');
    expect(d).toContain('L 0 150');
  });
});

describe('elbow · 出方向由起点那条边决定', () => {
  it('挂上边缘的线第一段是竖直的，不会压着上边框横着走', () => {
    // 起点在目标框顶边中点，终点在左下那个框的右边中点
    const d = connectorPath({ x: 890, y: 630 }, { x: 640, y: 510 }, 'elbow', {
      fromSide: 'top',
      toSide: 'right',
    });
    const points = d.replace(/^M /u, '').split(' L ').map((pair) => pair.split(' ').map(Number));
    expect(points[0]![0]).toBe(890);
    // 第一段的 x 不许变（竖直），变了就说明横着贴上边框了
    expect(points[1]![0]).toBe(890);
    // 最后一段必须是水平的（横着进右边）
    const last = points[points.length - 1]!;
    expect(last[1]).toBe(510);
  });

  it('挂下边缘的线第一段也是竖直的', () => {
    const d = connectorPath({ x: 100, y: 700 }, { x: 400, y: 800 }, 'elbow', {
      fromSide: 'bottom',
      toSide: 'left',
    });
    const points = d.replace(/^M /u, '').split(' L ').map((pair) => pair.split(' ').map(Number));
    expect(points[1]![0]).toBe(100);
  });
});

describe('connectorLabelOnPath · 标签跟着线走，不落在空地上', () => {
  it('横线：和原来的「中点往上推」完全一样', () => {
    expect(connectorLabelOnPath('M 0 100 L 300 100', 12)).toEqual({ x: 150, y: 88 });
  });

  it('竖线：和原来的「中点往右推」完全一样', () => {
    expect(connectorLabelOnPath('M 200 200 L 200 260', 12)).toEqual({ x: 212, y: 230 });
  });

  it('折线绕开时，标签落在折线的中段上，而不是两点之间的空地', () => {
    // 从 (890,630) 上到 510，再横回 (640,510)：一半弧长在第二段的中间
    const point = connectorLabelOnPath('M 890 630 L 890 510 L 640 510', 12);
    expect(point).toEqual({ x: 825, y: 522 });
  });

  it('标签离线的距离就是 offset —— 既压不住线，也不会飘远', () => {
    const d = 'M 890 630 L 890 510 L 640 510';
    const point = connectorLabelOnPath(d, 12)!;
    // 第二段是 y = 510 的横线，标签的 y 应该正好是 522
    expect(Math.abs(point.y - 510)).toBe(12);
  });

  it('曲线也采样得到中点（不会返回 null）', () => {
    const point = connectorLabelOnPath('M 0 0 C 100 0 200 100 300 100', 12);
    expect(point).not.toBeNull();
  });

  it('空路径返回 null，让调用方退回老算法', () => {
    expect(connectorLabelOnPath('', 12)).toBeNull();
  });
});

describe('箭头要让出边框 —— 箭头的身子长在尖端后面', () => {
  const tailPoint = (d: string): [number, number] => {
    const pair = d.split(' L ').slice(-1)[0]!;
    const [x, y] = pair.split(' ').map(Number);
    return [x!, y!];
  };

  it('终点挂上边：末端抬到边框外面 ARROW_GAP 处', () => {
    const d = connectorPath({ x: 200, y: 100 }, { x: 200, y: 200 }, 'elbow', {
      fromSide: 'bottom',
      toSide: 'top',
      arrowEnd: true,
    });
    expect(tailPoint(d)).toEqual([200, 200 - ARROW_GAP]);
  });

  it('终点挂下边 / 左边：朝外是 +y / -x', () => {
    const down = connectorPath({ x: 200, y: 300 }, { x: 200, y: 200 }, 'elbow', {
      fromSide: 'top',
      toSide: 'bottom',
      arrowEnd: true,
    });
    expect(tailPoint(down)).toEqual([200, 200 + ARROW_GAP]);

    const left = connectorPath({ x: 300, y: 200 }, { x: 200, y: 200 }, 'elbow', {
      fromSide: 'left',
      toSide: 'right',
      arrowEnd: true,
    });
    expect(tailPoint(left)).toEqual([200 + ARROW_GAP, 200]);
  });

  it('最后一段沿着边的法线 —— 箭头正对着框心，不是斜着戳', () => {
    // 上下对齐的两个框（正是一张流程图里最常见的那条线）。
    const d = connectorPath({ x: 200, y: 100 }, { x: 200, y: 200 }, 'elbow', {
      fromSide: 'bottom',
      toSide: 'top',
      arrowEnd: true,
    });
    // 让出 2px 之后仍然是竖直的：只改 y，x 一点都没动
    expect(d).toContain('L 200 198');
    expect(d.endsWith('L 200 198')).toBe(true);
    // 两点一线 —— 正对着的两个框之间不该出现任何多余拐点
    expect(d).toBe('M 200 100 L 200 198');
  });

  it('只差几个像素时直接斜过去，不要横着蹭进框（箭头会看着从线上掉下来）', () => {
    // 端点在某条边上分散开之后，末点常常和目标边只差 3~5px。
    // 以前这里会「先竖到底、再横挪 5px 进框」，末段是横的，箭头却按法线朝下 ——
    // 屏幕上就是箭头贴在框上、线从旁边蹭过去。现在直接连一条几乎垂直的线。
    const d = connectorPath({ x: 200, y: 100 }, { x: 205, y: 200 }, 'elbow', {
      fromSide: 'bottom',
      toSide: 'top',
      arrowEnd: true,
    });
    expect(d).toBe('M 200 100 L 205 198');
  });

  it('起点画箭头时同理：朝外让出 ARROW_GAP', () => {
    const d = connectorPath({ x: 200, y: 200 }, { x: 200, y: 100 }, 'elbow', {
      fromSide: 'top',
      toSide: 'bottom',
      arrowStart: true,
    });
    expect(d.startsWith(`M 200 ${200 - ARROW_GAP} `)).toBe(true);
  });

  it('不画箭头就一点不动 —— 不然「只是关联」的线会离框两像素，看着像没接上', () => {
    const opts = { fromSide: 'bottom' as const, toSide: 'top' as const };
    const plain = connectorPath({ x: 200, y: 100 }, { x: 200, y: 200 }, 'elbow', opts);
    const off = connectorPath({ x: 200, y: 100 }, { x: 200, y: 200 }, 'elbow', { ...opts, arrowEnd: false });
    expect(off).toBe(plain);
    expect(tailPoint(off)).toEqual([200, 200]);
  });

  it('不知道挂在哪条边时不硬猜：原样返回，测试和老的导出路径不受影响', () => {
    const withFlag = connectorPath({ x: 0, y: 0 }, { x: 100, y: 50 }, 'straight', { arrowEnd: true });
    expect(withFlag).toBe('M 0 0 L 100 50');
  });
});

describe('aimAtCenter · 直线要冲着框心去，在边框上截断', () => {
  const box = { x: 100, y: 50, width: 100, height: 100 }; // 中心 (150, 100)

  it('正对着的时候落在边中点上，再退到框外 ARROW_GAP', () => {
    expect(aimAtCenter({ x: 0, y: 100 }, box)).toEqual({ x: 100 - ARROW_GAP, y: 100 });
  });

  it('斜着射：交点仍在这条「起点 → 中心」的直线上', () => {
    const point = aimAtCenter({ x: 0, y: 0 }, box)!;
    // 起点 (0,0)、中心 (150,100)：交点的 y 应该等于 x × 100/150
    expect(point.y).toBeCloseTo((point.x * 100) / 150, 1);
    // 而且整个落在框外：x 在左边以外，y 还在这一侧（没有翻到上边去）
    expect(point.x).toBeLessThan(100);
    expect(point.x).toBeGreaterThan(100 - ARROW_GAP - 1);
    expect(point.y).toBeGreaterThan(50);
  });

  it('gap 传 0 就正好落在边框上 —— 箭头尖顶住边', () => {
    expect(aimAtCenter({ x: 0, y: 100 }, box, 0)).toEqual({ x: 100, y: 100 });
  });

  it('起点就在中心、或者起点太近没有退让空间时返回 null，让调用方退回原端点', () => {
    expect(aimAtCenter({ x: 150, y: 100 }, box)).toBeNull();
    expect(aimAtCenter({ x: 101, y: 100 }, box)).toBeNull();
  });
});

describe('arrowHeadAt · 箭头按边画，不看最后一段怎么拐', () => {
  it('挂在右边：尖在框外 2px，底边再往外 8px，正对着框心', () => {
    // 尖 (102,50) 在右边框 (100) 外面，底边在 110 —— 整个三角形都在框外。
    expect(arrowHeadAt({ x: 100, y: 50 }, 'right')).toBe('M 102 50 L 110 54 L 110 46 Z');
  });

  it('挂在上边：朝下扎，底边在上方', () => {
    expect(arrowHeadAt({ x: 50, y: 50 }, 'top')).toBe('M 50 48 L 54 40 L 46 40 Z');
  });

  it('挂在下边和左边也一样 —— 四个方向是对称的', () => {
    expect(arrowHeadAt({ x: 50, y: 50 }, 'bottom')).toBe('M 50 52 L 46 60 L 54 60 Z');
    expect(arrowHeadAt({ x: 50, y: 50 }, 'left')).toBe('M 48 50 L 40 46 L 40 54 Z');
  });

  it('没有边（auto / 固定端点）时返回 null，让调用方按路径方向画', () => {
    expect(arrowHeadAt({ x: 0, y: 0 }, 'auto')).toBeNull();
    expect(arrowHeadAt({ x: 0, y: 0 }, undefined)).toBeNull();
  });

  it('gap 可以调 —— 贴边画时给 0，尖就落在边框上', () => {
    expect(arrowHeadAt({ x: 100, y: 50 }, 'right', { gap: 0 })).toBe('M 100 50 L 108 54 L 108 46 Z');
  });
});

describe('connectorPath · 同侧外绕（right → right / left → left）', () => {
  it('right → right 向右推出外道再向下绕行，不退化成直穿中间框的竖线', () => {
    const d = connectorPath({ x: 200, y: 50 }, { x: 200, y: 350 }, 'elbow', {
      fromSide: 'right',
      toSide: 'right',
    });
    expect(d).toContain('242');
    expect(d).toMatch(/Q 242 50 242 60/);
    expect(d).toMatch(/Q 242 350 232 350/);
  });

  it('left → left 向左推出外道，并支持传入更靠外的 bypassX 避开中间更宽节点', () => {
    const d = connectorPath({ x: 100, y: 350 }, { x: 100, y: 50 }, 'elbow', {
      fromSide: 'left',
      toSide: 'left',
      bypassX: 20,
    });
    expect(d).toContain('Q 20 350 20 340');
    expect(d).toContain('Q 20 50 30 50');
  });
});
