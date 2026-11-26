import {
  ELEMENT_SIZE_DEFAULTS,
  SHAPE_KINDS,
  type CreateElementSpec,
  type ElementId,
  type ElementType,
  type ShapeKind,
} from '../types/canvas';

/**
 * 「鼠标现在是干什么的」。
 *
 * 之前画布只有一种鼠标行为：左键点元素 = 选中并拖动，点空白 = 平移。
 * 想放一个新元素只能去点工具栏，它替你决定落在哪（视口正中）。
 * 结果就是「鼠标只能干一件事」—— 用户没法自己决定这一次拖动是移动元素还是挪画布，
 * 也没法决定新东西落在哪。
 *
 * 现在把它显式化：工具栏选一个模式，鼠标的行为跟着变。
 *   - select / pan 是【鼠标模式】；
 *   - 其余五个是【放置模式】：选了之后在画布上点一下，元素落在你点的地方。
 *
 * 放在 ui 层而不是 canvas 层：这是「界面怎么操作」，不是「画布是什么」。
 * 数据模型里没有任何一个字段跟它有关，所以它不该进 src/types/canvas.ts。
 */

/**
 * 鼠标现在干什么。
 *
 * 每种图形都自带一个模式 —— 「选矩形」和「选圆柱」对用户来说是同一类动作，
 * 拆成两个概念只会让人多记一层。所以这里直接从 `SHAPE_KINDS` 派生：
 * 契约里加一种形状，工具栏就多一个按钮，不用回来改这个文件。
 */
export type ToolMode = 'select' | 'pan' | 'connect' | 'text' | 'note' | ShapeKind;

export const TOOL_MODE_KEY = 'ai-canvas.tool.v1';

/** 默认是选择 —— 打开就能拖东西，不用先学会切模式。 */
export const DEFAULT_TOOL_MODE: ToolMode = 'select';

export const TOOL_MODES: readonly ToolMode[] = [
  'select',
  'pan',
  'connect',
  'text',
  'note',
  ...SHAPE_KINDS,
];

export const TOOL_LABELS: Record<ToolMode, string> = {
  select: '选择',
  pan: '平移',
  connect: '连线',
  text: '文本',
  note: '便签',
  rect: '矩形',
  rounded: '圆角矩形',
  ellipse: '椭圆',
  diamond: '菱形',
  triangle: '三角形',
  hexagon: '六边形',
  cylinder: '圆柱',
};

/** 一个键一个模式，不重复。用 `modeForShortcut` 反查。 */
export const TOOL_SHORTCUTS: Record<ToolMode, string> = {
  select: 'v',
  pan: 'h',
  connect: 'c',
  text: 't',
  note: 'n',
  rect: 'r',
  rounded: 'u',
  ellipse: 'o',
  diamond: 'd',
  triangle: 'y',
  hexagon: 'x',
  cylinder: 'i',
};

export interface Creation {
  readonly type: ElementType;
  readonly shape?: ShapeKind;
  /** 新元素上的占位文字。用户双击就能改，但它不该是空的 —— 空的元素在画布上看不见。 */
  readonly text: string;
}

/** 哪些模式会新建元素。`select` / `pan` / `connect` 不在表里，返回 null 是它们的正常状态。 */
const SHAPE_CREATIONS = Object.fromEntries(
  SHAPE_KINDS.map((shape) => [shape, { type: 'shape', shape, text: '形状' } satisfies Creation]),
) as Record<ShapeKind, Creation>;

const CREATIONS: Partial<Record<ToolMode, Creation>> = {
  text: { type: 'text', text: '双击编辑文字' },
  note: { type: 'note', text: '双击编辑便签' },
  ...SHAPE_CREATIONS,
};

export function isToolMode(raw: unknown): raw is ToolMode {
  return typeof raw === 'string' && (TOOL_MODES as readonly string[]).includes(raw);
}

/**
 * 不认识的一律回落到选择。
 *
 * 存储里的值可能是上一个版本写的、也可能被人手改过。
 * 回落到「选择」而不是抛异常：一个模式名认不出来，不该让整个画布打不开。
 */
export function normalizeToolMode(raw: unknown): ToolMode {
  return isToolMode(raw) ? raw : DEFAULT_TOOL_MODE;
}

export function loadToolMode(): ToolMode {
  try {
    return normalizeToolMode(localStorage.getItem(TOOL_MODE_KEY));
  } catch {
    // 隐私模式下 localStorage 会抛。读不到就用默认值，别把界面带崩。
    return DEFAULT_TOOL_MODE;
  }
}

export function saveToolMode(mode: ToolMode): void {
  try {
    localStorage.setItem(TOOL_MODE_KEY, mode);
  } catch {
    // 存不下就算了 —— 用户这次的选择仍然生效，只是刷新后会回到默认。
  }
}

export function creationFor(mode: ToolMode): Creation | null {
  return CREATIONS[mode] ?? null;
}

/**
 * 点在哪里，东西就落在哪里。
 *
 * `at` 是鼠标位置（世界坐标），落点是元素的【中心】——
 * 用户心里的「放这里」指的是他指着的那一点，不是元素的左上角。
 */
export function specAt(mode: ToolMode, at: { x: number; y: number }): CreateElementSpec | null {
  const creation = creationFor(mode);
  if (creation === null) return null;

  const size = ELEMENT_SIZE_DEFAULTS[creation.type];
  const x = Math.round(at.x - size.width / 2);
  const y = Math.round(at.y - size.height / 2);

  return creation.shape === undefined
    ? { type: creation.type, text: creation.text, x, y }
    : { type: creation.type, shape: creation.shape, text: creation.text, x, y };
}

/**
 * 连线模式下点了一个元素，接下来该干什么。
 *
 * 连线的输入是「两个元素」，但鼠标一次只能点一个，
 * 所以它必须是两拍：第一下选起点，第二下选终点。
 * 把这个判断抽成纯函数，组件里就只剩「把结果交给 store」这一件事。
 *
 * 注意 `connect` 是**有方向的** —— 「开始 → 判断」和「判断 → 开始」
 * 是两条不同的线，工具层也不会替你去重。
 */
export type ConnectIntent =
  | { kind: 'start'; from: ElementId }
  | { kind: 'cancel' }
  | { kind: 'connect'; from: ElementId; to: ElementId };

export function connectIntent(pending: ElementId | null, clicked: ElementId): ConnectIntent {
  if (pending === null) return { kind: 'start', from: clicked };
  // 又点了起点自己 —— 用户是改主意了，不是想连一条自己到自己。
  if (pending === clicked) return { kind: 'cancel' };
  return { kind: 'connect', from: pending, to: clicked };
}

/** 键盘快捷键。**不认识的键返回 null**，不要回落 —— 否则随便按个键都会跳回选择模式。 */
export function modeForShortcut(key: string): ToolMode | null {
  const wanted = key.toLowerCase();
  if (wanted === '') return null;
  for (const mode of TOOL_MODES) {
    if (TOOL_SHORTCUTS[mode] === wanted) return mode;
  }
  return null;
}

/** 工具栏下面那行说明。告诉用户「现在拖一下会发生什么」。 */
export function describeToolMode(mode: ToolMode, pending = false): string {
  if (mode === 'select') return '拖动可以移动元素；空白处拖动框选，Shift 加选，中键拖动平移画布';
  if (mode === 'pan') return '拖动就是平移画布，不会选中元素';
  if (mode === 'connect') {
    return pending
      ? '再点另一个元素就连起来了 · Esc 取消'
      : '先点一个元素作为起点，再点另一个连起来 · Esc 取消';
  }
  return `在画布上点一下放置${TOOL_LABELS[mode]} · Esc 取消`;
}
