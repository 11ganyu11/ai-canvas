/* ============================================================================
 * 连线的 SVG path —— 从「两个端点」算出画得出来的 d 属性
 * ============================================================================
 * 连线元素自己没有几何（契约 §2-①）：它的位置由两端元素的 bounds 派生。
 * 所以这个函数是纯的：给两个世界坐标点 + 路由方式，返回一段 path 字符串。
 *
 * 数字统一四舍五入到 2 位。不这么做的话 path 里会出现
 * "M 199.99999999999997 200"，既难读又让快照比较变得脆弱。
 * ========================================================================== */
import type { AnchorSide, Bounds } from '../types/canvas';
import type { Point } from './viewport';

export type ConnectorRouting = 'straight' | 'orthogonal' | 'curve' | 'elbow';

/**
 * 从 A 连到 B，该从各自的哪条边出去。
 *
 * 为什么需要它：`endpointPoint()` 对 `anchor: 'auto'`（以及不写 anchor）
 * 返回的是**盒子正中心**。从中心连到中心，线有半截埋在盒子里、还得从
 * 中间那张图上穿过去 —— 用户看到的是「线从框里长出来又扎进下一个框」。
 *
 * 规则就是「朝着对方那条边」：主方向（|dy| >= |dx| 算竖向）决定用上下还是左右。
 * 相等时按竖向，只是为了让同样的输入永远给同样的答案。
 */
export function edgeAnchors(from: Bounds, to: Bounds): { from: AnchorSide; to: AnchorSide } {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);

  if (Math.abs(dy) >= Math.abs(dx)) {
    return dy >= 0 ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
  }
  return dx >= 0 ? { from: 'right', to: 'left' } : { from: 'left', to: 'right' };
}

/** 四舍五入到 2 位小数，再去掉多余的尾零。 */
function n(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 圆角折线（`elbow`）的两个常数。
 *
 * 为什么要有这种走线：思维导图、组织结构图这类「一父多子」的图，
 * 用三次贝塞尔会从父节点那里甩出一把细长的弧线 —— 远看就是蜘蛛腿，
 * 而且每条弧度都不一样，读不出「这些是同一层的」。折线 + 圆角读起来是
 * 一个干净的树杈：先横出去、再竖着走到孩子的行、最后横着进孩子。
 */
const ELBOW_STUB = 48;
/** 两端在任一轴上距离短于这个值时（没有传侧边），退化成直连避免在极窄缝里硬拐两个弯。 */
const ELBOW_MIN_SPAN = 56;
/** 转弯处切掉多少做圆弧。尖角在 1.5px 的细线上会显得毛，圆角没有。 */
const ELBOW_RADIUS = 10;
/** 对称树杈圆角半径：在有足够臂长时拐角更柔和。 */
const TREE_ELBOW_RADIUS = 12;
/** 两个方向差得这么小就当成对齐了，退化成一条直线 —— 平地上硬拐两个弯更难看。 */
const ELBOW_SAME_ROW = 8;

/**
 * 箭头尖端离边框留出的空隙（世界像素）。
 *
 * 为什么不是「尖端顶在边框上」：箭头是一个**向前指的三角形**，三角形的身子
 * 在尖端后面。尖端落在边框上，身子正好压进框里 —— 框是不透明的 DOM，画在上层，
 * 结果只剩一个尖出来，看起来像箭头被啃掉了一半。让出 2px，整个箭头都在外面。
 *
 * 2px 是有由来的：箭头长 7px、边框 1.5px，留 2px 时尖和框之间有一道看得见的缝，
 * 又不会让人觉得「线没接上」。
 */
export const ARROW_GAP = 2;

/** 箭头三角形的长度（沿线的方向）—— 和原来的 marker 一样长，视觉上不用重新适应。 */
export const ARROW_LENGTH = 8;
/** 箭头三角形底边的一半宽。长宽比接近 2:1，像手画的箭头，不像路标。 */
export const ARROW_HALF = 4;

/** 这条边朝外的方向。`auto` 没有法线 —— 不知道该往哪儿让。 */
function outwardNormal(side: AnchorSide | undefined): { x: number; y: number } | null {
  if (side === 'top') return { x: 0, y: -1 };
  if (side === 'bottom') return { x: 0, y: 1 };
  if (side === 'left') return { x: -1, y: 0 };
  if (side === 'right') return { x: 1, y: 0 };
  return null;
}

/**
 * 画箭头那一端的实际落点：从锚点沿边框法线**朝外**让出 `gap`。
 *
 * 只动这一个点，不动走线 —— 折线最后一段本来就在法线上（`sidePath` 保证的），
 * 缩短 2px 之后方向还是朝着框心，所以「箭头指向框心」和「箭头在框外」
 * 这两件事同时成立。端点没挂边框（`auto` / 固定坐标）时原样返回。
 */
function arrowTip(point: Point, side: AnchorSide | undefined, on: boolean): Point {
  if (!on) return point;
  const normal = outwardNormal(side);
  if (normal === null) return point;
  return { x: n(point.x + normal.x * ARROW_GAP), y: n(point.y + normal.y * ARROW_GAP) };
}

function elbowPath(x1: number, y1: number, x2: number, y2: number, options: ElbowOptions = {}): string {
  const { fromSide, toSide } = options;

  /**
   * 知道两端挂在哪条边时，**必须按边的法线方向进出**。
   *
   * 不知道（老调用点 / 导出时才补）就按主轴猜 —— 猜错的表现很具体：
   * 「检查网络后重试」挂在右边的中点上，按主轴猜成竖走，线就沿着
   * 那个框的右边框往上爬，看起来像连到了角上，还跟边框重合。
   */
  if (fromSide !== undefined && toSide !== undefined) {
    return sidePath(x1, y1, x2, y2, fromSide, toSide, true, options.bypassX);
  }

  const dx = x2 - x1;
  const dy = y2 - y1;

  if (Math.abs(dy) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y1} L ${x2} ${y2}`;
  if (Math.abs(dx) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`;
  // 两个节点挨得很近时（比如父节点右边缘到孩子左边缘只有 30px），
  // 折线得在这么短的一段里拐两个 90 度弯，看着像被揉皱的线。
  // 这种距离直接斜着连一条直线更干净。
  if (Math.abs(dx) < ELBOW_MIN_SPAN || Math.abs(dy) < ELBOW_MIN_SPAN) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }

  const horizontal = Math.abs(dx) >= Math.abs(dy);
  return horizontal ? pathH(x1, y1, x2, y2, true) : pathV(x1, y1, x2, y2, true);
}

/**
 * 按两端的边来走线：`rounded` 控制圆角（elbow）还是尖角（orthogonal）。
 *
 * 三种情况：
 * - 两端都横（左/右）：横竖横
 * - 两端都竖（上/下）：竖横竖
 * - 一横一竖：拐一次，前提是沿出边方向走得出去；走不出去就退化成另一种
 */
function sidePath(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  fromSide: AnchorSide,
  toSide: AnchorSide,
  rounded: boolean,
  bypassX?: number,
): string {
  const fromHoriz = fromSide === 'left' || fromSide === 'right';
  const toHoriz = toSide === 'left' || toSide === 'right';

  if (fromHoriz === toHoriz) {
    // 同侧外绕（例如流程图右侧跨层长线 right → right、左侧回边 left → left）：
    // 必须先向外侧推出一条干净的外道再转弯，绝不能退化成直穿中间方框的竖线。
    if (fromHoriz && fromSide === toSide) {
      return sameSideBypassH(x1, y1, x2, y2, fromSide, rounded, bypassX);
    }
    return fromHoriz ? pathH(x1, y1, x2, y2, rounded) : pathV(x1, y1, x2, y2, rounded);
  }

  if (fromHoriz) {
    // 出方向由**起点所在边**决定：挂左边就往左出，挂右边就往右出。
    const sx = fromSide === 'left' ? -1 : 1;
    if ((x2 - x1) * sx >= 0) {
      // 横到目标的 x，再竖着进它的上/下边。
      // 拐角往哪边弯，看的是**往终点去的方向**（y2 在哪边），不是「那条边朝外是哪边」——
      // 进下边是从下往上走，边法线却朝下；照法线弯，圆角会先往下扎一截再折回来，
      // 在屏幕上就是拐角处多出一个朝下的钩子（用户说的「线段会乱」）。
      const vy = y2 >= y1 ? 1 : -1;
      const r = Math.min(ELBOW_RADIUS, Math.abs(x2 - x1), Math.abs(y2 - y1));
      if (rounded && r >= 1) {
        return `M ${x1} ${y1} L ${n(x2 - sx * r)} ${y1} Q ${x2} ${y1} ${x2} ${n(y1 + vy * r)} L ${x2} ${y2}`;
      }
      return `M ${x1} ${y1} L ${x2} ${y1} L ${x2} ${y2}`;
    }
    // 目标在反方向：横着出不去，改成先竖着走
    return pathV(x1, y1, x2, y2, rounded);
  }

  // 起点挂在上下边：出方向同样由**起点所在边**决定。
  const sy = fromSide === 'top' ? -1 : 1;
  if ((y2 - y1) * sy >= 0) {
    // 竖到目标的 y，再横着进它的左/右边。同上的道理：弯的方向跟着 x2 走。
    const hx = x2 >= x1 ? 1 : -1;
    const r = Math.min(ELBOW_RADIUS, Math.abs(y2 - y1), Math.abs(x2 - x1));
    if (rounded && r >= 1) {
      return `M ${x1} ${y1} L ${x1} ${n(y2 - sy * r)} Q ${x1} ${y2} ${n(x1 + hx * r)} ${y2} L ${x2} ${y2}`;
    }
    return `M ${x1} ${y1} L ${x1} ${y2} L ${x2} ${y2}`;
  }
  return pathH(x1, y1, x2, y2, rounded);
}

/** 同侧外绕轨道（right → right 走右侧外道，left → left 走左侧外道），用于跨层长边与回边避让中间节点。 */
function sameSideBypassH(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  side: 'left' | 'right',
  rounded: boolean,
  bypassX?: number,
): string {
  const dy = y2 - y1;
  if (Math.abs(dy) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const outDir = side === 'right' ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  const bypass = 42;
  const fallbackX = side === 'right' ? Math.max(x1, x2) + bypass : Math.min(x1, x2) - bypass;
  const outerX = n(
    bypassX === undefined
      ? fallbackX
      : side === 'right'
        ? Math.max(fallbackX, bypassX)
        : Math.min(fallbackX, bypassX),
  );
  const arm1 = Math.abs(outerX - x1);
  const arm2 = Math.abs(outerX - x2);
  const r = n(Math.min(ELBOW_RADIUS, arm1 / 2, arm2 / 2, Math.abs(dy) / 2));
  if (!rounded || r < 1) {
    return `M ${x1} ${y1} L ${outerX} ${y1} L ${outerX} ${y2} L ${x2} ${y2}`;
  }
  return [
    `M ${x1} ${y1}`,
    `L ${n(outerX - outDir * r)} ${y1}`,
    `Q ${outerX} ${y1} ${outerX} ${n(y1 + sy * r)}`,
    `L ${outerX} ${n(y2 - sy * r)}`,
    `Q ${outerX} ${y2} ${n(outerX - outDir * r)} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

/** 横 → 竖 → 横（两端都挂在左右边上时用这个） */
function pathH(x1: number, y1: number, x2: number, y2: number, rounded: boolean): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  // 差得比 `ELBOW_SAME_ROW` 还少时，拐那两个直角是自找难看：先走到 y2、
  // 再横挪 5px 进框，末段就变成横的 —— 箭头按边法线画，于是箭头顶在框边上，
  // 线却是从侧面「蹭」过去的，看着像箭头从线上掉下来了（用户报的就是这个）。
  // 直接连一条几乎垂直的线：肉眼看不出一度不到的斜度，末段也还是朝框的那一侧。
  if (Math.abs(dy) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y2}`;
  if (Math.abs(dx) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  // 先横到 mid、竖着走到 y2、再横进孩子。
  // 常见列间距（<= 96px）时 mid 正好落在父子正中 50%，左右 1:1 对称，不再左短右长。
  const mid = n(x1 + sx * Math.min(ELBOW_STUB, Math.abs(dx) / 2));
  const r = n(Math.min(TREE_ELBOW_RADIUS, Math.abs(mid - x1) / 2, Math.abs(dy) / 2));
  if (!rounded) return `M ${x1} ${y1} L ${mid} ${y1} L ${mid} ${y2} L ${x2} ${y2}`;
  return [
    `M ${x1} ${y1}`,
    `L ${n(mid - sx * r)} ${y1}`,
    `Q ${mid} ${y1} ${mid} ${n(y1 + sy * r)}`,
    `L ${mid} ${n(y2 - sy * r)}`,
    `Q ${mid} ${y2} ${n(mid + sx * r)} ${y2}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

/** 竖 → 横 → 竖（两端都挂在上下边上时用这个） */
function pathV(x1: number, y1: number, x2: number, y2: number, rounded: boolean): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  // 同上：末段必须朝框的那一侧，否则箭头和线看起来是两截。
  if (Math.abs(dy) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y2}`;
  if (Math.abs(dx) < ELBOW_SAME_ROW) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const sx = dx >= 0 ? 1 : -1;
  const sy = dy >= 0 ? 1 : -1;
  const mid = n(y1 + sy * Math.min(ELBOW_STUB, Math.abs(dy) / 2));
  const r = n(Math.min(TREE_ELBOW_RADIUS, Math.abs(mid - y1) / 2, Math.abs(dx) / 2));
  if (!rounded) return `M ${x1} ${y1} L ${x1} ${mid} L ${x2} ${mid} L ${x2} ${y2}`;
  return [
    `M ${x1} ${y1}`,
    `L ${x1} ${n(mid - sy * r)}`,
    `Q ${x1} ${mid} ${n(x1 + sx * r)} ${mid}`,
    `L ${n(x2 - sx * r)} ${mid}`,
    `Q ${x2} ${mid} ${x2} ${n(mid + sy * r)}`,
    `L ${x2} ${y2}`,
  ].join(' ');
}

export interface ElbowOptions {
  /** 起点挂在元素的哪条边上。有它才能保证「从右边出就横着出」。 */
  fromSide?: AnchorSide;
  /** 终点挂在元素的哪条边上。 */
  toSide?: AnchorSide;
  /**
   * 这一端要画箭头（默认不画）。画的话把路径末端沿法线朝外让出 `ARROW_GAP`，
   * 让箭头整个落在框外面（见 `arrowTip` 的注释）。默认关掉是为了让
   * 「不知道侧边」的老调用点和测试保持原样 —— 没有侧边也没有法线可让。
   */
  arrowStart?: boolean;
  /** 同上，终点那一端。 */
  arrowEnd?: boolean;
  /** 同侧外绕（right→right / left→left）时的外道 X 坐标，用于避开中间更宽节点并错开多条外绕线。 */
  bypassX?: number;
}

/**
 * 算出连线的 SVG path。
 *
 * - straight    : 两点一线
 * - orthogonal  : 拐一次直角。往 Y 方向走得多就在 Y 中点拐，否则在 X 中点拐；
 *                 两端已经对齐时退化成一条直线（画三段重叠的线看着会有毛刺）
 * - curve       : 三次贝塞尔，控制点沿主轴推出距离的 40%
 * - elbow       : 圆角折线（先横、再竖、再横）。给了 `options.fromSide/toSide`
 *                 就按边的法线进出；没给就按主轴猜（老调用点保持原样）
 */
export function connectorPath(
  from: Point,
  to: Point,
  routing: ConnectorRouting = 'straight',
  options: ElbowOptions = {},
): string {
  const start0 = arrowTip(from, options.fromSide, options.arrowStart === true);
  const end0 = arrowTip(to, options.toSide, options.arrowEnd === true);
  const x1 = n(start0.x);
  const y1 = n(start0.y);
  const x2 = n(end0.x);
  const y2 = n(end0.y);
  const start = `M ${x1} ${y1}`;
  const end = `${x2} ${y2}`;

  if (routing === 'elbow') return elbowPath(x1, y1, x2, y2, options);

  if (routing === 'curve') {
    const { fromSide, toSide } = options;
    // 知道两端挂在哪条边时，严格按边的外法线方向推控制点：
    // 横向树（right → left）永远纯水平切线 C midX y1 midX y2 x2 y2，
    // 数学上保证同一父节点的有序子分支严格单调、绝不交缠（XMind / 飞书风格）。
    if (fromSide !== undefined && toSide !== undefined) {
      const fromH = fromSide === 'left' || fromSide === 'right';
      const toH = toSide === 'left' || toSide === 'right';
      if (fromH && toH) {
        const midX = n((x1 + x2) / 2);
        return `${start} C ${midX} ${y1} ${midX} ${y2} ${end}`;
      }
      if (!fromH && !toH) {
        const midY = n((y1 + y2) / 2);
        return `${start} C ${x1} ${midY} ${x2} ${midY} ${end}`;
      }
      const n1 = outwardNormal(fromSide);
      const n2 = outwardNormal(toSide);
      const dist = Math.max(24, Math.hypot(x2 - x1, y2 - y1) * 0.45);
      const c1 = n1 === null ? { x: x1, y: y1 } : { x: n(x1 + n1.x * dist), y: n(y1 + n1.y * dist) };
      const c2 = n2 === null ? { x: x2, y: y2 } : { x: n(x2 + n2.x * dist), y: n(y2 + n2.y * dist) };
      return `${start} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end}`;
    }

    const dx = x2 - x1;
    const dy = y2 - y1;
    // 老调用点没传侧边时，沿主轴推出控制点：竖着连就推 y，横着连就推 x。
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const c1 = vertical ? { x: x1, y: n(y1 + dy * 0.4) } : { x: n(x1 + dx * 0.4), y: y1 };
    const c2 = vertical ? { x: x2, y: n(y2 - dy * 0.4) } : { x: n(x2 - dx * 0.4), y: y2 };
    return `${start} C ${c1.x} ${c1.y} ${c2.x} ${c2.y} ${end}`;
  }

  if (routing === 'orthogonal') {
    if (options.fromSide !== undefined && options.toSide !== undefined) {
      return sidePath(x1, y1, x2, y2, options.fromSide, options.toSide, false, options.bypassX);
    }
    // 已经对齐就直接画一条，别输出三段重叠的路径。
    if (x1 === x2 || y1 === y2) return `${start} L ${end}`;

    if (Math.abs(y2 - y1) >= Math.abs(x2 - x1)) {
      const mid = n((y1 + y2) / 2);
      return `${start} L ${x1} ${mid} L ${x2} ${mid} L ${end}`;
    }
    const mid = n((x1 + x2) / 2);
    return `${start} L ${mid} ${y1} L ${mid} ${y2} L ${end}`;
  }

  return `${start} L ${end}`;
}

/**
 * 连线标签该画在哪。
 *
 * 为什么不直接用 SVG 的 `textPath` 把文字排在线上：文字会**沿着线的方向旋转**。
 * 竖着的连线一多，整张图的标签全是躺倒的，而且线正好从字中间穿过去。
 * 所以改成在两点中点的基础上，**朝线的侧方推出去一点**：
 * 竖着连往右推，横着连往上推 —— 这也是手绘流程图时的习惯。
 *
 * `orthogonal` 要特殊处理：两端不对齐时线会拐到「中段」去，而中段是一条
 * 横穿 midY 的横线（或竖穿 midX 的竖线）—— 正好压在「两点中点的侧方」上。
 * 这时候要让开的是**中段那条线**，不是两端连成的那条假想直线。
 * 两端已对齐时 orthogonal 退化成直线，照直连的规则走就行。
 */
export function connectorLabelPoint(
  from: Point,
  to: Point,
  offset = 12,
  routing: ConnectorRouting = 'straight',
): Point {
  const x = n((from.x + to.x) / 2);
  const y = n((from.y + to.y) / 2);
  const vertical = Math.abs(to.y - from.y) >= Math.abs(to.x - from.x);

  if (routing === 'orthogonal' && n(from.x) !== n(to.x) && n(from.y) !== n(to.y)) {
    // 中段的朝向和主轴垂直：竖着走的线，中段是横的。
    return vertical ? { x, y: n(y - offset) } : { x: n(x + offset), y };
  }

  return vertical ? { x: n(x + offset), y } : { x, y: n(y - offset) };
}


/* ============================================================================
 * 标签要贴在**真正画出来的那条线**上
 * ============================================================================
 * 原来标签放在「两个端点的中点朝侧方推一点」。两点之间没有线的时候这不成立：
 * 折线绕了一大圈、或者把菱形拖成了正方形让走线换了个方向，中点就落在了
 * 空地上 —— 用户看到的是一句「否」飘在画布中央，根本不知道它属于哪条线。
 *
 * 所以标签的位置改成从 path 本身取：沿路径走一半弧长，再沿该处的法线让开。
 * 直线、已对齐的折线算出来和原来完全一样（法线就是那个侧方），
 * 只有「线不经过两点中间」的情况会变 —— 那正是原来出错的情况。
 */

export interface PathSegment {
  from: Point;
  to: Point;
  length: number;
}

/** 把 `d` 拆成折线（Q / C 采样成小段）。只认我们自己生成的命令。 */
export function pathSegments(d: string, steps = 8): PathSegment[] {
  const tokens = d.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/giu) ?? [];
  const segments: PathSegment[] = [];
  let current: Point = { x: 0, y: 0 };
  let start: Point = { x: 0, y: 0 };
  let index = 0;

  const push = (to: Point): void => {
    const length = Math.hypot(to.x - current.x, to.y - current.y);
    if (length > 0) segments.push({ from: current, to, length });
    current = to;
  };
  const num = (): number => Number(tokens[index++]);

  while (index < tokens.length) {
    const token = tokens[index++]!;
    if (/^[a-z]$/u.test(token)) {
      // 相对命令（我们不用，但别让别人的 path 把解析器弄崩）
      const upper = token.toUpperCase();
      if (upper === 'M') { current = { x: current.x + num(), y: current.y + num() }; start = current; }
      else if (upper === 'L') push({ x: current.x + num(), y: current.y + num() });
      else if (upper === 'Z') push(start);
      continue;
    }
    if (!/^[a-z]$/iu.test(token)) continue;
    const cmd = token.toUpperCase();
    if (cmd === 'M') { current = { x: num(), y: num() }; start = current; continue; }
    if (cmd === 'L') { push({ x: num(), y: num() }); continue; }
    if (cmd === 'H') { push({ x: num(), y: current.y }); continue; }
    if (cmd === 'V') { push({ x: current.x, y: num() }); continue; }
    if (cmd === 'Z') { push(start); continue; }
    if (cmd === 'Q') {
      const cx = num(); const cy = num(); const x = num(); const y = num();
      const ox = current.x; const oy = current.y;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const mt = 1 - t;
        push({ x: mt * mt * ox + 2 * mt * t * cx + t * t * x, y: mt * mt * oy + 2 * mt * t * cy + t * t * y });
      }
      continue;
    }
    if (cmd === 'C') {
      const c1x = num(); const c1y = num(); const c2x = num(); const c2y = num(); const x = num(); const y = num();
      const ox = current.x; const oy = current.y;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const mt = 1 - t;
        push({
          x: mt * mt * mt * ox + 3 * mt * mt * t * c1x + 3 * mt * t * t * c2x + t * t * t * x,
          y: mt * mt * mt * oy + 3 * mt * mt * t * c1y + 3 * mt * t * t * c2y + t * t * t * y,
        });
      }
      continue;
    }
  }
  return segments;
}

/**
 * 标签该画在哪：沿路径走到一半弧长，再沿该处的法线让开 `offset`。
 *
 * 法线的取法沿用原来的手绘习惯：横着的线把字推**上方**，竖着的线推**右方**。
 * 这样直线和「两端已对齐」的折线算出来的点跟老实现一模一样。
 */
export function connectorLabelOnPath(d: string, offset = 12, along = 0.5): Point | null {
  const segments = pathSegments(d);
  if (segments.length === 0) return null;

  const total = segments.reduce((sum, segment) => sum + segment.length, 0);
  const target = total * Math.min(1, Math.max(0, along));
  let walked = 0;
  let hit = segments[segments.length - 1]!;
  for (const segment of segments) {
    if (walked + segment.length >= target) { hit = segment; break; }
    walked += segment.length;
  }

  const ratio = hit.length === 0 ? 0 : (target - walked) / hit.length;
  const x = hit.from.x + (hit.to.x - hit.from.x) * ratio;
  const y = hit.from.y + (hit.to.y - hit.from.y) * ratio;
  const dx = hit.to.x - hit.from.x;
  const dy = hit.to.y - hit.from.y;
  const length = Math.hypot(dx, dy) || 1;
  // 法线 (dy, -dx)：横线朝上、竖线朝右，和原来「侧方推一点」的习惯一致。
  return { x: n(x + (dy / length) * offset), y: n(y - (dx / length) * offset) };
}

/**
 * 箭头这个三角形该画在哪儿 —— 自己画，不用 SVG `<marker>`。
 *
 * 为什么不用 marker：`<marker>` 有一个自己的视口，**默认会把超出视口的部分裁掉**。
 * `orient="auto"` 又是绕着 `refX/refY` 旋转的，三角形被转过去之后有一半落在
 * 视口外面 —— 屏幕上看到的是「半个箭头」，像被谁啃掉了一角（真机上就是这个样子）。
 * 换成自己算三个点，方向就是路径最后一段的方向，长度也不会被视口影响。
 *
 * 方向的含义：终点箭头指向**前进方向**（也就是框内、框心那侧），起点箭头指回
 * 来处。尖端已经由 `connectorPath` 沿法线让出 `ARROW_GAP`，所以整个三角形
 * 都落在框外面，箭头又正对着框心 —— 这两件事是同一个法线给的，不会互相打架。
 */
export function arrowHeadPath(d: string, at: 'start' | 'end' = 'end'): string | null {
  const segments = pathSegments(d);
  if (segments.length === 0) return null;
  const segment = at === 'start' ? segments[0]! : segments[segments.length - 1]!;
  if (segment.length === 0) return null;

  const tip = at === 'start' ? segment.from : segment.to;
  const dirX = (tip.x - (at === 'start' ? segment.to.x : segment.from.x)) / segment.length;
  const dirY = (tip.y - (at === 'start' ? segment.to.y : segment.from.y)) / segment.length;
  // 线太短时按比例缩，别让箭头比线还长
  const back = Math.min(ARROW_LENGTH, segment.length);
  const half = (ARROW_HALF * back) / ARROW_LENGTH;
  const baseX = tip.x - dirX * back;
  const baseY = tip.y - dirY * back;
  // 底边的两个角：沿法线各让半个底边
  const px = -dirY * half;
  const py = dirX * half;
  return [
    `M ${n(tip.x)} ${n(tip.y)}`,
    `L ${n(baseX + px)} ${n(baseY + py)}`,
    `L ${n(baseX - px)} ${n(baseY - py)}`,
    'Z',
  ].join(' ');
}

/**
 * 按**这条边的法线**画箭头，不看路径最后一段朝哪儿。
 *
 * 为什么不能只看最后一段：折线的末段方向由 `sidePath` 决定，两端侧边的组合
 * 一换（一横一竖），末段就会先横着走一段再竖着进 —— 箭头被画成横的，
 * 明明该扎进上边。用户看到的就是「箭头朝向不对」。侧边本身已经说明箭头
 * 该朝哪儿（法线指向框内），用它算，方向就不可能错。
 *
 * 位置和 `connectorPath` 里的 `arrowTip` 一致：尖在框外 `gap` 处，整个三角形
 * 落在框外面，尖正对着框心。
 */
export function arrowHeadAt(
  point: Point,
  side: AnchorSide | undefined,
  options: { gap?: number; length?: number; half?: number } = {},
): string | null {
  const out = outwardNormal(side);
  if (out === null) return null;
  const gap = options.gap ?? ARROW_GAP;
  const length = options.length ?? ARROW_LENGTH;
  const half = options.half ?? ARROW_HALF;
  const tipX = point.x + out.x * gap;
  const tipY = point.y + out.y * gap;
  const baseX = tipX + out.x * length;
  const baseY = tipY + out.y * length;
  // 底边的两个角沿切线各让半个底边
  const px = -out.y * half;
  const py = out.x * half;
  return [
    `M ${n(tipX)} ${n(tipY)}`,
    `L ${n(baseX + px)} ${n(baseY + py)}`,
    `L ${n(baseX - px)} ${n(baseY - py)}`,
    'Z',
  ].join(' ');
}

/**
 * 直线连到「框心」为止：从 `from` 朝盒子中心射一条线，取它和边框的交点，
 * 再沿射线退回 `gap`（正好落在框外面）。
 *
 * 为什么直线要这么算：直连的两个端点本来是两边的**边中点**，两点连线并不经过
 * 目标的中心 —— 斜着的框上，箭头就会斜着扎进去，看起来像瞄准了边框上的某一点。
 * 用户要的是「箭头指向框心」，那就得让这条线本身就冲着框心去，在边框上截断。
 * 折线不用它：折线最后一段已经在法线上，天然正对框心。
 */
export function aimAtCenter(from: Point, bounds: Bounds, gap = ARROW_GAP): Point | null {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const dx = cx - from.x;
  const dy = cy - from.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;

  const ux = dx / length;
  const uy = dy / length;
  const halfW = Math.max(1, bounds.width / 2);
  const halfH = Math.max(1, bounds.height / 2);
  // 射线到中心还要走多远：先撞到哪条边，就按哪条算
  const tx = Math.abs(ux) > 1e-9 ? halfW / Math.abs(ux) : Infinity;
  const ty = Math.abs(uy) > 1e-9 ? halfH / Math.abs(uy) : Infinity;
  const distance = Math.min(tx, ty);
  if (!Number.isFinite(distance)) return null;

  const back = distance + gap;
  if (back >= length) return null;
  return { x: n(cx - ux * back), y: n(cy - uy * back) };
}
