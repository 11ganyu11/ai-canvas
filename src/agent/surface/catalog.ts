/**
 * 受控卡片（surface）的目录 —— 模型能画什么，这里说了算。
 *
 * 为什么不直接让模型吐 HTML / React：
 * ①**安全**：吐 HTML 等于让它往页面里塞任意节点和事件，一条 `<img onerror>`
 *   就能把 key 从 localStorage 里带走；
 * ②**一致**：聊天里的东西必须和画布同一套视觉，模型换一套写法就散架了；
 * ③**可校验**：白名单 + 引用检查能在渲染前把错结构挡掉，错的那张卡不会
 *   变成一片白屏 —— 而是变成一句「这张卡的第 3 个组件引用了不存在的第 9 个」。
 *
 * 命名对齐 A2UI v1.0（`id` / `component` / `children`），但只借它的形状，
 * 不引它的 transport：我们仍然是一条 SSE 流、一套工具循环。将来真要换
 * 官方 renderer，字段名不用改。
 */

/** 白名单里的组件种类。加一种要同时改这里、校验、渲染三处。 */
export type SurfaceKind =
  | 'card'
  | 'row'
  | 'column'
  | 'text'
  | 'button'
  | 'chip'
  | 'divider'
  | 'kv'
  | 'element-ref';

export const SURFACE_KINDS: readonly SurfaceKind[] = [
  'card',
  'row',
  'column',
  'text',
  'button',
  'chip',
  'divider',
  'kv',
  'element-ref',
];

/**
 * 点一下发生什么。
 *
 * `ask` = 把那句话填进输入框发出去（和后续建议条同一条路，但不经过模型二次改写）。
 * `canvas` = 本地直接执行：撤销一步、选中几个元素。这类动作**不经过模型** ——
 * 「撤销」这种按钮再走一轮 token 去执行，慢且没必要。
 */
export interface SurfaceAction {
  kind: 'ask' | 'canvas';
  /** ask：要发出去的那句话。 */
  text?: string;
  /** canvas：执行哪条本地命令。 */
  command?: 'undo' | 'select';
  /** canvas/select：要选中的元素 id。 */
  ids?: string[];
}

/** 一张卡里的一个节点。字段按种类取值，没用到的留空。 */
export interface SurfaceComponent {
  id: string;
  component: SurfaceKind;
  /** 容器的子节点 id（渲染顺序即数组顺序）。 */
  children?: string[];
  /** text 的正文。 */
  text?: string;
  /** 补充说明（灰色小字）。 */
  detail?: string;
  /** button / chip 上的字。 */
  label?: string;
  /** button / chip 点下去做什么。 */
  action?: SurfaceAction;
  /** kv 的键值对。 */
  items?: Array<{ label: string; value: string }>;
  /** element-ref 指向的画布元素。 */
  elementId?: string;
  /** 语气：warn 用来标「这里有毛病」，ok 用来标「这步成了」。 */
  tone?: 'normal' | 'warn' | 'ok';
}

/** 一张卡：一棵从 `root` 长出来的树。组件是扁平的，靠 id 连起来（A2UI 的邻接表）。 */
export interface Surface {
  title?: string;
  root: string;
  components: SurfaceComponent[];
}

/**
 * 上限。这些数字不是拍脑袋：一次回答里塞 40 个以上组件，用户在侧栏里
 * 只会看到一个滚不到底的卡片；深度超过 6 层，缩进已经把文字挤成一条。
 */
export const SURFACE_LIMITS = {
  components: 40,
  depth: 6,
  text: 280,
  children: 12,
} as const;

/** 容器类组件 —— 它们必须有 children，别的不能有。 */
export function isContainer(kind: SurfaceKind): boolean {
  return kind === 'card' || kind === 'row' || kind === 'column';
}

/** 从 `root` 起深度优先遍历，按渲染顺序给出每个节点的深度。防御环引用。 */
export function walkSurface(surface: Surface): Array<{ node: SurfaceComponent; depth: number }> {
  const byId = new Map(surface.components.map((node) => [node.id, node]));
  const seen = new Set<string>();
  const out: Array<{ node: SurfaceComponent; depth: number }> = [];
  const stack: Array<{ id: string; depth: number }> = [{ id: surface.root, depth: 1 }];
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const node = byId.get(item.id);
    if (node === undefined) continue;
    out.push({ node, depth: item.depth });
    const kids = node.children ?? [];
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      stack.push({ id: kids[i]!, depth: item.depth + 1 });
    }
  }
  return out;
}

/** 一张卡里所有按钮/链接型动作 —— 界面据此判断要不要挂事件。 */
export function actionsOf(surface: Surface): SurfaceAction[] {
  return walkSurface(surface)
    .map(({ node }) => node.action)
    .filter((action): action is SurfaceAction => action !== undefined);
}

/** 给人看的一句话摘要（工具结果里用，不进模型上下文）。 */
export function describeSurface(surface: Surface): string {
  const nodes = walkSurface(surface);
  const buttons = nodes.filter(({ node }) => node.component === 'button').length;
  const refs = nodes.filter(({ node }) => node.component === 'element-ref').length;
  const parts: string[] = [`${nodes.length} 个组件`];
  if (buttons > 0) parts.push(`${buttons} 个按钮`);
  if (refs > 0) parts.push(`${refs} 个元素引用`);
  const title = surface.title === undefined || surface.title === '' ? '' : `「${surface.title}」`;
  return `画了一张卡片${title}：${parts.join('、')}。`;
}