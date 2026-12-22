/* ============================================================================
 * 智能画布 · 画布数据契约  (FROZEN CONTRACT v1)
 * ============================================================================
 * 本文件是三条并行线（A 画布 / B Agent / C 界面）的唯一共享契约。
 *
 * 依赖方向（不可逆）：
 *      protocol.ts  --->  canvas.ts  --->  (无)
 * 也就是说 canvas.ts 不许 import protocol.ts 或任何 UI / 网络代码。
 *
 * 改动规则：任何字段的增 / 删 / 改，必须在群里说明，并同步更新
 *           fixtures/sample-canvas.json 与 docs/CONTRACT.md。
 *
 * 5 条已冻结的语义约定（详见 docs/CONTRACT.md）：
 *   1. 坐标  x / y 是元素包围盒的【左上角】，世界坐标 px，不是屏幕坐标。
 *            屏幕坐标 = (世界坐标 - viewport) * zoom，只由渲染层换算。
 *   2. ID    只有 CanvasStore 能生成最终 ElementId。
 *            批量创建时用 { ref: "n1" } 做批内临时引用，由 store 解析成真实 ID。
 *   3. 校验  工具层做「业务校验」，store 做「结构校验」，两层都要有，
 *            任何一层都不许假设另一层已经拦住了。
 *   4. 状态  只有 store 能改状态。工具只能读 store + 调 store 的写方法。
 *            撤销栈与操作日志由 store 统一维护，工具自己不记日志。
 *   5. 时序  所有写操作返回一个 CanvasPatch；并发写以 store 的调用顺序为准。
 * ========================================================================== */

/* ---------------------------------------------------------------- 基础 ---- */

export type ElementId = string;

/** 画布支持的元素类型。P0 要求 ≥3 种，这里给了 4 种。 */
export type ElementType = 'text' | 'shape' | 'note' | 'connector';

/** 世界坐标下的轴对齐包围盒。连线的 bounds 是它两个端点的外接盒（派生值）。 */
export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 视口。世界坐标 → 屏幕坐标：screen = (world - viewport.xy) * zoom */
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/** 元素样式的扁平可选集合。扁平是刻意的：LLM 生成 partial patch 最容易。 */
export interface ElementStyle {
  /** 图表主题随元素保存，局部换色和撤销后仍可据此整理。 */
  diagramTheme?: string;
  /* 通用 */
  fill?: string;              // 背景色，CSS 颜色，如 '#FDE68A'
  stroke?: string;            // 描边色
  strokeWidth?: number;       // 描边宽度 px
  opacity?: number;           // 0 ~ 1

  /* 文本 */
  color?: string;             // 文字颜色
  fontSize?: number;          // px
  fontWeight?: 'normal' | 'bold';
  textAlign?: 'left' | 'center' | 'right';

  /* 形状 */
  cornerRadius?: number;      // px，矩形圆角

  /* 连线 */
  strokeStyle?: 'solid' | 'dashed' | 'dotted';
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /**
   * 这条线被用户亲手拖过走向（`rerouteSides`）。
   *
   * 为什么需要这个标记：进/出边默认**按几何现算**（对方在哪一侧就从哪一侧进出），
   * 这样拖着方框挪位置时线会自己跟过去。但用户手动拖过的那条线是明确的选择，
   * 得让它在盒子挪动之后还留在原来那条边上 —— 否则一松手就被几何纠正回去。
   * 只有渲染层读它，不影响存储格式的兼容性。
   */
  manualRoute?: boolean;
}

/** 元素元信息。createdBy / updatedBy 现在没用上，但 P1「区分用户与 Agent 操作」直接可用。 */
export interface ElementMeta {
  createdAt: string;          // ISO 8601
  updatedAt: string;
  createdBy?: ActorId;
  updatedBy?: ActorId;
}

/** 操作者。'user:alice' / 'agent:gpt-4o' 这种带前缀的字符串。 */
export type ActorId = string;

/* ------------------------------------------------------------ 元素类型 ---- */

interface ElementCommon {
  id: ElementId;
  /** z 是权威的层级值，越大越靠上。elements 数组本身保持 z 升序，但数组顺序不作数。 */
  z: number;
  style: ElementStyle;
  meta: ElementMeta;
}

/**
 * 文本框。text 在给定 width 内自动折行。
 *
 * ⚠️ height 由谁定：**不是 store**。真实高度要靠字体度量（DOM / Canvas 的 measureText），
 * 而 store 是纯数据层，没有 DOM，也不该为了量文字去依赖 jsdom。约定：
 *   1. 创建时由调用方（工具层）给 height；省略时 store 用 ELEMENT_SIZE_DEFAULTS.text；
 *   2. 渲染层测出真实高度后，通过 store.updateElements() 回写 —— 这是一次正常的
 *      可撤销 patch，所以文字换行导致的撑高也可以被撤销。
 * 这样 store 保持可单测，文本测量归渲染层（它本来就有 DOM）。
 */
export interface TextElement extends ElementCommon {
  type: 'text';
  x: number;
  y: number;
  width: number;
  height: number;
  /** 角度，绕元素中心，顺时针，单位度。默认 0。 */
  rotation: number;
  text: string;
  /**
   * 文字装不下时自动把框放高。省略 = 开。
   *
   * 用控制点手动改过一次大小就变成 `false` —— 「框跟着字走」和「字跟着框走」
   * 是两种活法，用户亲手定了尺寸之后就不该再被自动改回去。
   */
  autoSize?: boolean;
  /** 可选：关联的目标子画布项目 ID，用于在画布节点上直接下钻跳转。 */
  linkProjectId?: string;
}

/**
 * 图形有哪几种。
 *
 * 这是唯一一份清单 —— 校验（store / 持久化）、工具入参枚举、检索器的中文名、
 * 渲染，全都从这里取。以前这个联合散在五个文件里各写一遍，
 * 加一种形状就得记得改五处，漏一处就是「能画出来但工具不让建」。
 */
export const SHAPE_KINDS = [
  'rect',
  'rounded',
  'ellipse',
  'diamond',
  'triangle',
  'hexagon',
  'cylinder',
] as const;

export type ShapeKind = (typeof SHAPE_KINDS)[number];

/** 图形。text 是图形内居中的标签，可为空字符串。 */
export interface ShapeElement extends ElementCommon {
  type: 'shape';
  shape: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  text: string;
  /** 可选：关联的目标子画布项目 ID，用于在画布节点上直接下钻跳转。 */
  linkProjectId?: string;
}

/** 便签。和 shape 的区别是语义（Agent 能识别「便签」这个意图）和默认配色。 */
export interface NoteElement extends ElementCommon {
  type: 'note';
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  text: string;
  /** 可选：关联的目标子画布项目 ID，用于在画布节点上直接下钻跳转。 */
  linkProjectId?: string;
}

/** 连线端点。anchor 决定接线落在目标元素的哪一侧。 */
export type AnchorSide = 'auto' | 'top' | 'right' | 'bottom' | 'left';

export type ConnectorEndpoint =
  | { kind: 'element'; elementId: ElementId; anchor: AnchorSide }
  /** 自由端点，世界坐标。 */
  | { kind: 'point'; x: number; y: number };

/** 连线。没有 x/y/width/height —— 几何完全由 from / to 决定。 */
export interface ConnectorElement extends ElementCommon {
  type: 'connector';
  from: ConnectorEndpoint;
  to: ConnectorEndpoint;
  routing: ConnectorRouting;
  /** 连线中点的标签，可为空。 */
  label: string;
}

export type CanvasElement =
  | TextElement
  | ShapeElement
  | NoteElement
  | ConnectorElement;

/** 有矩形几何的元素。连线的几何是派生的，所以不在这个联合里。 */
export type GeometricElement = TextElement | ShapeElement | NoteElement;

export type GeometricElementType = GeometricElement['type'];

/**
 * ActorId 变成人看得懂的名字。
 *
 * 为什么放在契约层而不是某个界面文件里：`agent/history.ts`（给模型的文字汇报）
 * 和 `ui/log-groups.ts`（界面上的日志）都要用同一套规则。各写一份的结果是
 * 同一笔改动在对话里叫「张三」、在日志里叫「user:张三」—— 用户会以为是两条记录。
 *
 * 认不出来的一律原样返回：历史数据里可能有别的写法，**猜错了比不猜更糟**。
 */
export function actorDisplayName(actor: ActorId): string {
  if (actor === '') return '未知';
  // `user:local` 是 v1 的默认署名，它不是一个「叫 local 的人」——
  // 印成「local 3 次」会让人以为画布上还有第三个人在改。
  if (actor === 'user:local') return '用户';
  if (actor.startsWith('user:')) return actor.slice('user:'.length) || '用户';
  if (actor.startsWith('agent:')) return 'Agent';
  if (actor === 'system' || actor.startsWith('system:')) return '系统';
  return actor;
}

export function isGeometric(el: CanvasElement): el is GeometricElement {
  return el.type !== 'connector';
}

export function isConnector(el: CanvasElement): el is ConnectorElement {
  return el.type === 'connector';
}

/* -------------------------------------------------------------- 画布文档 ---- */

/**
 * 连线走线方式的**唯一**清单。
 *
 * 为什么要集中一份：这个枚举原来在五个地方各抄了一遍（契约、持久化、
 * 三个工具的入参、store 的结构校验）。加 `elbow` 那次漏了 store，
 * 结果工具调 store 时被拒（`未知 routing："elbow"`），而工具自己的校验
 * 明明通过了 —— 报错信息指着入参，可入参没错。
 */
export const CONNECTOR_ROUTINGS = ['straight', 'orthogonal', 'curve', 'elbow'] as const;
export type ConnectorRouting = (typeof CONNECTOR_ROUTINGS)[number];

export const CANVAS_SCHEMA_VERSION = 1 as const;

export interface CanvasDoc {
  /** 空画布预先选择的图表主题，首批元素继承。 */
  initialDiagramTheme?: string;
  schemaVersion: typeof CANVAS_SCHEMA_VERSION;
  id: string;
  title: string;
  /** 不变量：按 z 升序存放。读取方可以直接依赖顺序，但判断层级请用 z。 */
  elements: CanvasElement[];
  viewport: Viewport;
  updatedAt: string;
}

export function createEmptyDoc(id = 'doc-1', title = '未命名画布'): CanvasDoc {
  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id,
    title,
    elements: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: new Date().toISOString(),
  };
}

/* ------------------------------------------------------------ 几何工具 ---- */

/**
 * 取元素的包围盒。
 * 连线返回两个端点的外接盒（端点在元素上时用该元素的 bounds 计算）。
 * 需要读 store 来解析端点，所以外部元素表以参数传入。
 */
export function getElementBounds(
  el: CanvasElement,
  lookup?: (id: ElementId) => CanvasElement | undefined,
): Bounds {
  if (!isConnector(el)) {
    return { x: el.x, y: el.y, width: el.width, height: el.height };
  }
  const a = endpointPoint(el.from, lookup);
  const b = endpointPoint(el.to, lookup);
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/** 解析端点到世界坐标的一个代表点（接线侧的中点，或自由点）。 */
export function endpointPoint(
  ep: ConnectorEndpoint,
  lookup?: (id: ElementId) => CanvasElement | undefined,
): { x: number; y: number } {
  if (ep.kind === 'point') return { x: ep.x, y: ep.y };
  const target = lookup?.(ep.elementId);
  if (!target || isConnector(target)) return { x: 0, y: 0 };
  const { x, y, width, height } = target;
  switch (ep.anchor) {
    case 'top': return { x: x + width / 2, y };
    case 'bottom': return { x: x + width / 2, y: y + height };
    case 'left': return { x, y: y + height / 2 };
    case 'right': return { x: x + width, y: y + height / 2 };
    case 'auto':
    default: return { x: x + width / 2, y: y + height / 2 };
  }
}

/** 两个包围盒的最近边缘距离。相交返回 0。 */
export function boundsDistance(a: Bounds, b: Bounds): number {
  const dx = Math.max(a.x - (b.x + b.width), b.x - (a.x + a.width), 0);
  const dy = Math.max(a.y - (b.y + b.height), b.y - (a.y + a.height), 0);
  return Math.hypot(dx, dy);
}

export function boundsContains(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

/**
 * 两个包围盒是否相交。
 *
 * 语义是【闭区间】：边正好相切也算相交。这是刻意的 —— 和 boundsDistance() 对齐
 * （相切时它返回 0），否则「查视口内的元素」和「算两个元素的间距」会在边界上打架。
 * queryElements({ within }) 与 P1「发现重叠元素」都只认这一个判定，不要各写一版。
 */
export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return (
    a.x <= b.x + b.width &&
    b.x <= a.x + a.width &&
    a.y <= b.y + b.height &&
    b.y <= a.y + a.height
  );
}

/* ------------------------------------------------------------ 相对定位 ---- */

/** 相对某个锚点元素的放置方向。 */
export type RelativeDirection = 'below' | 'above' | 'right' | 'left' | 'inside';

/** 相对定位的默认间距 px。40 ≈ 一个刚好够连线的间隙。 */
export const DEFAULT_RELATIVE_GAP = 40;

/**
 * 把「放在锚点的某个方向」算成包围盒左上角坐标。
 *
 * 为什么要有它：大模型算不准绝对像素坐标。tldraw 的 agent starter kit 为此要把
 * 坐标先做 offset 偏移、四舍五入，收到模型输出后再反算回来。与其这样，不如让
 * 模型说「放在 s2 下方」，由这里算 —— 模型只说语义，坐标由确定性代码负责。
 *
 * 对齐规则：below / above 水平居中对齐锚点，right / left 垂直居中对齐锚点。
 * 这是流程图的视觉习惯 —— 上下排的节点若按左边缘对齐会显得歪。
 * inside 在锚点内部居中，忽略 gap。
 *
 * 纯函数：不读 store、不改参数。store 只负责把锚点解析出来再调它 ——
 * 布局算法住在契约里（和 endpointPoint 同构），store 不因此变胖。
 */
export function resolveRelativePosition(
  anchor: Bounds,
  size: { width: number; height: number },
  direction: RelativeDirection,
  gap: number = DEFAULT_RELATIVE_GAP,
): { x: number; y: number } {
  const centeredX = anchor.x + (anchor.width - size.width) / 2;
  const centeredY = anchor.y + (anchor.height - size.height) / 2;
  switch (direction) {
    case 'below':
      return { x: centeredX, y: anchor.y + anchor.height + gap };
    case 'above':
      return { x: centeredX, y: anchor.y - gap - size.height };
    case 'right':
      return { x: anchor.x + anchor.width + gap, y: centeredY };
    case 'left':
      return { x: anchor.x - gap - size.width, y: centeredY };
    case 'inside':
      return { x: centeredX, y: centeredY };
  }
}

/**
 * 所有元素包围盒的并集。空数组返回 null。
 *
 * lookup 必须传：连线的端点要解析到元素才能算出真实位置，
 * 漏传会让端点塌缩到 (0,0)，把画布范围撑大 —— 这个坑已经被契约测试抓过一次。
 */
export function unionBounds(
  elements: Iterable<CanvasElement>,
  lookup?: (id: ElementId) => CanvasElement | undefined,
): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;
  for (const el of elements) {
    const b = getElementBounds(el, lookup);
    found = true;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (!found) return null;
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * 每个元素接了多少条连线（进 + 出）。连线自身不出现在结果里。
 *
 * 这段逻辑同时被三处需要：上下文构建器的 ElementDigest.degree、
 * 界面的元素列表、以及 P1「发现孤立节点」。放在契约文件里，避免三份实现漂移。
 */
export function computeDegrees(elements: Iterable<CanvasElement>): Map<ElementId, number> {
  const degrees = new Map<ElementId, number>();
  for (const el of elements) {
    if (isConnector(el)) continue;
    if (!degrees.has(el.id)) degrees.set(el.id, 0);
  }
  for (const el of elements) {
    if (!isConnector(el)) continue;
    for (const ep of [el.from, el.to]) {
      if (ep.kind !== 'element') continue;
      degrees.set(ep.elementId, (degrees.get(ep.elementId) ?? 0) + 1);
    }
  }
  return degrees;
}

/** 没有任何连线的非连线元素。P1「Agent 主动发现画布问题」的输入候选，不代表一定是问题。 */
export function findIsolatedElements(elements: CanvasElement[]): CanvasElement[] {
  const degrees = computeDegrees(elements);
  return elements.filter((el) => !isConnector(el) && (degrees.get(el.id) ?? 0) === 0);
}

/* ---------------------------------------------------------------- Patch ---- */

/**
 * 一条可逆的原子改动。
 * add / remove 都保留完整的元素快照，update 保存改前改后整元素，
 * 撤销 = 倒序取反，不需要额外信息。代价是内存，对本项目量级完全可接受。
 */
export type PatchOp =
  | { kind: 'add'; element: CanvasElement }
  | { kind: 'remove'; element: CanvasElement }
  | { kind: 'update'; before: CanvasElement; after: CanvasElement };

/** 谁发起了这次改动。P1「区分用户与 Agent 操作」靠这个字段。 */
export type PatchSource = 'user' | 'agent' | 'system';

export interface CanvasPatch {
  id: string;
  ops: PatchOp[];
  source: PatchSource;
  /**
   * 具体是谁做的：'user:alice' / 'agent:gpt-4o'。
   *
   * source 只分「人 / Agent / 系统」三档，而 P1「多人协同区分用户与 Agent 操作」
   * 要回答的是「哪个用户」。现在加一个可选字段的成本是 0，以后再加要改所有写入点。
   *
   * ⚠️ 它跟着 `source` 走，不是「画布的主人是谁」：`source: 'agent'` 的改动
   * 署名是 Agent，哪怕这一刻坐在画布前面的是张三。两边混起来的话，
   * 「谁改了什么」会永远答错 —— 用户屏幕上写着自己名字的那几条，其实是 Agent 干的。
   */
  actor?: ActorId;
  /** Agent 发起时带上对应的工具调用 id，用于把日志和对话消息串起来。 */
  toolCallId?: string;
  /**
   * Agent 发起时带上工具的中文名（「创建元素」「删除元素」…）。
   *
   * 和 toolCallId 的区别：id 只对**当次会话**有意义 —— 重启之后对话没了，
   * 光看 id 谁也不知道那是什么工具干的。名字跟着 patch 一起存进 IndexedDB，
   * 昨天的日志今天翻出来仍然说得清「这一条是哪个功能干的」。
   */
  toolName?: string;
  /** 一句人类可读的摘要，直接给界面和操作日志用。 */
  summary: string;
  createdAt: string;
}

export function invertPatch(patch: CanvasPatch): CanvasPatch {
  const ops: PatchOp[] = [];
  for (let i = patch.ops.length - 1; i >= 0; i -= 1) {
    const op = patch.ops[i]!;
    if (op.kind === 'add') ops.push({ kind: 'remove', element: op.element });
    else if (op.kind === 'remove') ops.push({ kind: 'add', element: op.element });
    else ops.push({ kind: 'update', before: op.after, after: op.before });
  }
  return {
    id: `inv-${patch.id}`,
    ops,
    source: 'system',
    // 撤销是系统干的，不是「刚才那个人又改了一次」。带着署名，日志里才分得清
    // 「Agent 改的」和「你按了撤销」—— 不然两条会并成同一段。
    actor: 'system',
    summary: `撤销：${patch.summary}`,
    createdAt: new Date().toISOString(),
  };
}

/* --------------------------------------------------- 工具用的输入结构 ---- */

/**
 * 批内临时引用。一次 create_elements 里先建 3 个节点再造 2 条连线时，
 * 连线还不知道节点的真实 ID —— 就写 { ref: 'n1' }，由 store 在同一个事务里解析。
 */
export type ElementRefSpec = { id: ElementId } | { ref: string };

export type EndpointSpec =
  | { id: ElementId; anchor?: AnchorSide }
  | { ref: string; anchor?: AnchorSide }
  | { x: number; y: number };

/**
 * 省略几何尺寸时 store 用的默认值。
 *
 * 为什么要冻结：模型经常只说「加一个开始节点」而不给 width / height。
 * 不冻结的话，A 的 store 和 B 的工具会各给一套默认值，同一张画布上就会
 * 出现两种尺寸的同类元素。
 * 数值直接对齐 fixtures/sample-canvas.json 里的实际用量（t1 = 320×40）。
 */
export const ELEMENT_SIZE_DEFAULTS: Record<ElementType, { width: number; height: number }> = {
  text: { width: 320, height: 40 },
  shape: { width: 160, height: 60 },
  note: { width: 200, height: 120 },
  /** 连线没有几何。这里填 0 只为满足类型，store 不许读它。 */
  connector: { width: 0, height: 0 },
};

/**
 * 创建元素的入参。刻意做得宽松（大量 optional）而不是严格的判别联合：
 * 输入是 LLM 生成的，运行时校验逃不掉，严格类型只会让工具作者多写一堆转换。
 * 校验职责在工具层 + store 的 validateCreateSpec()。
 */
export interface CreateElementSpec {
  /** 批内引用名，唯一即可，例如 'n1'。同批的连线用它来指向本批创建的节点。 */
  ref?: string;
  type: ElementType;

  /* 几何（connector 不需要）。省略时由 relativeTo 或 ELEMENT_SIZE_DEFAULTS 决定。 */
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;

  /**
   * 相对定位：放在某个已有元素（或同批 ref）的某个方向。
   *
   * 给了 relativeTo 就【以它为准】，同一条 spec 里的 x / y 被忽略 ——
   * 不要让「两个都给了」变成一个要靠猜的歧义。
   * direction 省略时按 'below'，gap 省略时按 DEFAULT_RELATIVE_GAP。
   */
  relativeTo?: ElementRefSpec;
  direction?: RelativeDirection;
  gap?: number;

  /* 内容 */
  text?: string;
  shape?: ShapeElement['shape'];
  label?: string;
  /** 只对 text 有意义。见 `TextElement.autoSize`；复制一个文本时要一起带过去。 */
  autoSize?: boolean;
  /** 可选：关联的目标子画布项目 ID（仅几何节点）。 */
  linkProjectId?: string;

  /* 连线端点 */
  from?: EndpointSpec;
  to?: EndpointSpec;
  routing?: ConnectorElement['routing'];

  style?: ElementStyle;

  /**
   * 层级。省略时 store 取「当前最大 z + 1」，也就是新元素盖在最上面。
   * 显式给出则原样使用，允许把元素插进已有层之间。
   * ⚠️ 不要拿数组下标当 z —— fixture 里的 z 是 0,1,2,10,11,12,20 这种留了间隔的值，
   * 就是这个原因：删掉一个元素时，别的元素层级不该跟着变。
   */
  z?: number;
}

/** 元素的局部更新。只写要改的字段。 */
export interface ElementPatch {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  text?: string;
  label?: string;
  shape?: ShapeElement['shape'];
  routing?: ConnectorElement['routing'];
  from?: ConnectorEndpoint;
  to?: ConnectorEndpoint;
  z?: number;
  style?: ElementStyle;
  /** 只有文本元素有；设成 false 就是「别再自动帮我长高」。 */
  autoSize?: boolean;
  /** 几何节点关联的目标画布项目 ID；传 null 或空串可解除关联。 */
  linkProjectId?: string | null;
}

export interface UpdateElementSpec {
  id: ElementId;
  patch: ElementPatch;
}

/* ------------------------------------------------------------- 查询 ---- */

/** 元素查询条件。关键词检索 / 视口裁剪 / 邻居查找都走这一个入口。 */
export interface ElementQuery {
  ids?: ElementId[];
  types?: ElementType[];
  /** 大小写不敏感的子串匹配，匹配 text / label / id。P0 的关键词检索。 */
  keyword?: string;
  /** 只返回与该包围盒相交的元素。 */
  within?: Bounds;
  /** 只返回与指定元素有连线或包含关系的元素。 */
  nearElementId?: ElementId;
  limit?: number;
}

/* -------------------------------------------------------- Store 契约 ---- */

/**
 * 画布状态机的公开接口。B 写工具时只允许通过它改画布，C 的界面只允许通过它读。
 * 实现由 A 负责（Zustand + IndexedDB），但接口形状在这里冻结。
 *
 * 写方法的约定按「改的是什么」分三类，不要混：
 *
 * 1. 元素写方法 —— createElements / updateElements / deleteElements
 *    做结构校验，不合法就抛 CanvasStoreError（不返回半成品 patch）；
 *    返回 CanvasPatch，并记进撤销栈 + 操作日志。
 *
 * 2. applyPatch —— 【底层原语】，不记日志、不返回 patch、不做业务校验。
 *    undo() 内部就是 applyPatch(invertPatch(最后一条))。它要是也记日志，
 *    undo 会把自己推回撤销栈 → 无限循环。重放历史也用这个。
 *
 * 3. setSelection / setViewport / setActor —— 改的是【UI 状态或环境】，不是元素。
 *    不产生 patch，不进撤销栈。撤销一次改动不会把选中态和视口一起倒回去
 *    （用户按 Cmd+Z 时预期只有画布内容回到过去）。
 */
/**
 * 一次性快照，给 React 的 useSyncExternalStore 用。
 *
 * ⚠️ 最关键的一条约束：状态没变时 getSnapshot() 必须返回【同一个引用】。
 * 每次调用都新建对象的话，useSyncExternalStore 会认为状态一直在变 →
 * 无限重渲染 → 白屏。所以 store 内部缓存快照，只在真正变化时才换新对象。
 */
export interface CanvasSnapshot {
  readonly doc: CanvasDoc;
  readonly selection: ElementId[];
  readonly actor: ActorId;
}

export interface CanvasStoreApi {
  /* 读 */
  getDoc(): CanvasDoc;
  getElement(id: ElementId): CanvasElement | undefined;
  listElements(): CanvasElement[];
  queryElements(query: ElementQuery): CanvasElement[];
  getSelection(): ElementId[];
  getHistory(): CanvasPatch[];
  /** 重做栈（给按钮置灰用）。和 `getHistory()` 一样只读。 */
  getRedoHistory(): CanvasPatch[];
  /**
   * 操作日志：画布上发生过的**全部**改动，只增不减（有上限）。
   *
   * 和 `getHistory()` **不是一回事**，别混用：
   * - `getHistory()` 是撤销栈 —— 「还能退几步」，`undo()` 一 pop 就没了。
   * - `getLog()` 是履历 —— `undo()` 自己也会往里写一条（摘要以「撤销：」开头），
   *   被撤销的那一条**仍然留在日志里**。
   *
   * 界面上的「操作日志」面板读的是这个。给 Agent 讲「刚才谁改了什么」也读这个。
   */
  getLog(): CanvasPatch[];

  /* 订阅（给渲染层用） */
  /**
   * 订阅一切「值得重渲染」的变化：元素增删改、undo、applyPatch、
   * 选中态、视口、actor。
   *
   * 同步调用监听器，并且在状态【已经改完】之后 —— 监听器里读到的必须是新值。
   * 返回退订函数，可以安全地重复调用。
   *
   * 读方法（getDoc / listElements / …）一律【不通知】：
   * 否则监听器里读一次状态就再触发一次，直接死循环。
   *
   * 某个监听器抛错不会影响写操作本身，也不会影响其它监听器：
   * 状态早就改完了，通知只是善后，UI 的一个 bug 不该把 Agent 的写入一起带走。
   */
  subscribe(listener: () => void): () => void;
  /**
   * 订阅「每一笔落地的改动」。比 `subscribe` 多了一样东西：**patch 本身**。
   *
   * 为什么必须有这个：`subscribe` 是在 `setDoc` 里同步通知的，而日志是在
   * 那之后才追加的 —— 在 `subscribe` 的回调里读 `getLog()` 拿到的是**上一拍**。
   * 同步层要靠 patch 发给别的标签页，抢那一拍就会漏掉每一笔。
   */
  onPatch(listener: (patch: CanvasPatch) => void): () => void;
  /** 当前快照。引用稳定，可直接交给 useSyncExternalStore。 */
  getSnapshot(): CanvasSnapshot;

  /* 写 · 元素（返回可撤销 patch，记日志） */
  createElements(
    specs: CreateElementSpec[],
    source?: PatchSource,
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch;
  updateElements(
    specs: UpdateElementSpec[],
    source?: PatchSource,
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch;
  deleteElements(
    ids: ElementId[],
    source?: PatchSource,
    toolCallId?: string,
    toolName?: string,
  ): CanvasPatch;

  /* 写 · UI 状态与环境（不产生 patch） */
  setSelection(ids: ElementId[]): void;
  /**
   * 整张换掉：文档、操作日志、撤销栈一起换 —— 切项目走这条。
   *
   * **撤销栈必须清空**：两个项目共用一条撤销栈，切过去按一次撤销，
   * 撤掉的是上一个项目里的改动，而屏幕上那张图会莫名其妙少一块。
   * 日志不清空的话，新项目的「操作日志」里会出现别人家的历史。
   *
   * 它**不产生 patch**：换整张图这件事本身不该被记成一笔改动，
   * 否则用户切一个项目，日志里就多一条「改了 N 个元素」。
   */
  replaceDoc(doc: CanvasDoc, log?: readonly CanvasPatch[]): void;
  /**
   * 只改标题。进文档、落盘、触发重渲染，但**不进撤销栈、不记日志** ——
   * 改项目名不该变成一步可以撤销的画布操作。
   */
  setDocTitle(title: string): void;
  setInitialDiagramTheme(id: string): void;
  /**
   * 视口属于 CanvasDoc，会被持久化 —— 平移/缩放画布后刷新必须能恢复。
   * 原契约漏了它：doc.viewport 有字段却没有任何方法能写。
   */
  setViewport(viewport: Viewport): void;
  /** 当前操作者。用于 P1「区分用户与 Agent 的操作」和 patch.actor。 */
  setActor(actor: ActorId): void;
  getActor(): ActorId;

  /* 撤销 / 重放（底层原语，见上文第 2 条） */
  undo(): CanvasPatch | null;
  /**
   * 重做：把刚撤销的那一笔原样放回去。没有可重做的返回 null。
   *
   * 和 `undo()` 对称的一条规矩：**任何新改动都会清空重做栈**。撤销之后
   * 又画了个新框，那条老路就走不回去了 —— 留着只会让用户点「重做」时
   * 把三分钟前删掉的东西又贴回来。
   */
  redo(): CanvasPatch | null;
  applyPatch(patch: CanvasPatch): void;
  /**
   * 应用一个**自己产生**的 patch —— 进撤销栈、进操作日志。
   *
   * 和 `applyPatch` 只差这一件事。给「一次换掉整张画布」这类操作（比如导入 JSON）用：
   * 那种操作如果走底层原语，界面上写的「不想要了就按撤销」就是假话，
   * 日志里也查不到，用户会觉得画布被什么东西吞掉了。
   */
  applyUserPatch(patch: CanvasPatch): void;
  /**
   * 应用**别人**（另一个标签页 / 另一台机器）发来的 patch。
   *
   * 和 `applyPatch` 只差一件事：**它进操作日志**。远端那笔改动和本机的一样
   * 都是画布上真实发生过的事，日志里不写就成了「画布莫名其妙自己变了」。
   * 但它**不进撤销栈** —— 本机按一次撤销，不该把别人刚做的东西撤掉。
   */
  /**
   * @param options.force 跳过硬碰硬的时间比较，整条照单全收（房间快照用）。
   */
  applyRemotePatch(patch: CanvasPatch, options?: { force?: boolean }): void;
}

/** store 抛出的结构级错误码。工具层要按它决定给模型什么纠正建议。 */
export type CanvasStoreErrorCode =
  /** 结构不合法：必填字段缺失、数值非有限（NaN/Infinity）、type 不认识等。 */
  | 'VALIDATION_FAILED'
  /** 引用了一个画布上不存在的元素 id。 */
  | 'ELEMENT_NOT_FOUND'
  /** 要创建的 id 已在画布上，或在同一批 spec 内重复。 */
  | 'DUPLICATE_ID'
  /** 批内 { ref } 解析失败 —— 既不在本批、也不在画布上。整批回滚。 */
  | 'UNRESOLVED_REF'
  /**
   * 连线的端点指向了【另一条连线】。
   *
   * 为什么必须在这里拒绝：连线的几何是派生的 —— endpointPoint() 需要一个有真实
   * x/y 的目标。指向连线会让它走到 `if (!target || isConnector(target)) return {x:0,y:0}`，
   * 也就是【静默产出 (0,0) 的错误几何】，画面上表现为线飞到左上角，而且不报错。
   * 与其渲染出鬼影，不如在写入前就拒掉。
   *
   * ⚠️ 别误报：元素级的环（A→B→A、A→B→C→A）是【合法】的。
   * 流程图的重试回边、状态机的循环就该这样画。
   */
  | 'CYCLE_DETECTED';

/** store 抛出的结构级错误。工具层应当 catch 它并转成 ToolResult 的失败分支。 */
export class CanvasStoreError extends Error {
  constructor(
    public readonly code: CanvasStoreErrorCode,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'CanvasStoreError';
  }
}
