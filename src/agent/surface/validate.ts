/**
 * 校验一张卡。
 *
 * 这里的原则和工具参数一致：**错在哪就说哪**，让模型自己改一版重发，
 * 而不是把半张破卡渲染出来。所以返回的是「问题清单」，不是布尔值 ——
 * 布尔值模型没法改，问题清单它能照着修。
 *
 * 检查顺序按「结构 → 引用 → 内容」走：结构错了，后面每条都会跟着报错，
 * 一次刷屏二十条错误反而把唯一有用的那条埋了。
 */
import {
  SURFACE_KINDS,
  SURFACE_LIMITS,
  isContainer,
  walkSurface,
  type Surface,
  type SurfaceAction,
  type SurfaceComponent,
  type SurfaceKind,
} from './catalog';

export interface SurfaceIssue {
  /** 指到哪一段：`components[3].label` 这种。 */
  path: string;
  message: string;
}

export type SurfaceResult =
  | { ok: true; surface: Surface }
  | { ok: false; issues: SurfaceIssue[] };

/** 给模型看的错误条数上限。再多它也不会逐条改，只会整段重写。 */
export const MAX_ISSUES = 6;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseAction(raw: unknown, path: string, issues: SurfaceIssue[]): SurfaceAction | undefined {
  if (!isObject(raw)) {
    issues.push({ path, message: 'action 得是一个对象，形如 {"kind":"ask","text":"修一下这里"}。' });
    return undefined;
  }
  const kind = raw.kind;
  if (kind === 'ask') {
    const text = textOf(raw.text);
    if (text === '') {
      issues.push({ path: `${path}.text`, message: 'ask 动作要带 text —— 点下去总得说句话。' });
      return undefined;
    }
    if (text.length > SURFACE_LIMITS.text) {
      issues.push({ path: `${path}.text`, message: `ask 的 text 太长了（上限 ${SURFACE_LIMITS.text} 字）。` });
      return undefined;
    }
    return { kind: 'ask', text };
  }
  if (kind === 'canvas') {
    const command = raw.command;
    if (command !== 'undo' && command !== 'select') {
      issues.push({ path: `${path}.command`, message: 'canvas 动作的 command 只能是 "undo" 或 "select"。' });
      return undefined;
    }
    if (command === 'undo') return { kind: 'canvas', command };
    const ids = raw.ids;
    if (!Array.isArray(ids) || ids.length === 0) {
      issues.push({ path: `${path}.ids`, message: 'select 动作要带 ids —— 不说选谁，按钮点下去没反应。' });
      return undefined;
    }
    const clean = ids.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map((id) => id.trim());
    if (clean.length !== ids.length) {
      issues.push({ path: `${path}.ids`, message: 'ids 里每一项都得是非空字符串。' });
      return undefined;
    }
    return { kind: 'canvas', command: 'select', ids: clean };
  }
  issues.push({ path: `${path}.kind`, message: 'action.kind 只能是 "ask" 或 "canvas"。' });
  return undefined;
}

/** 一个组件自己的字段齐不齐。不碰引用关系 —— 那是下一趟的事。 */
function parseComponent(raw: unknown, index: number, issues: SurfaceIssue[]): SurfaceComponent | null {
  const path = `components[${index}]`;
  if (!isObject(raw)) {
    issues.push({ path, message: '组件得是一个对象。' });
    return null;
  }
  const id = textOf(raw.id);
  if (id === '') {
    issues.push({ path: `${path}.id`, message: '每个组件都要有 id —— 别的组件靠它引用。' });
    return null;
  }
  const kind = textOf(raw.component);
  if (!(SURFACE_KINDS as readonly string[]).includes(kind)) {
    issues.push({
      path: `${path}.component`,
      message: `没有这种组件「${kind}」。能用的只有：${SURFACE_KINDS.join(' / ')}。`,
    });
    return null;
  }
  const node: SurfaceComponent = { id, component: kind as SurfaceKind };

  if (raw.tone !== undefined) {
    if (raw.tone !== 'normal' && raw.tone !== 'warn' && raw.tone !== 'ok') {
      issues.push({ path: `${path}.tone`, message: 'tone 只能是 "normal" / "warn" / "ok"。' });
    } else {
      node.tone = raw.tone;
    }
  }

  if (isContainer(node.component)) {
    const children = raw.children;
    if (!Array.isArray(children) || children.length === 0) {
      issues.push({ path: `${path}.children`, message: `${node.component} 是容器，得用 children 列出自组件 id。` });
      return null;
    }
    if (children.length > SURFACE_LIMITS.children) {
      issues.push({ path: `${path}.children`, message: `一个容器最多放 ${SURFACE_LIMITS.children} 个子组件。` });
      return null;
    }
    const ids = children.filter((child): child is string => typeof child === 'string' && child.trim() !== '');
    if (ids.length !== children.length) {
      issues.push({ path: `${path}.children`, message: 'children 里每一项都得是组件的 id 字符串。' });
      return null;
    }
    node.children = ids.map((child) => child.trim());
  } else if (raw.children !== undefined) {
    issues.push({ path: `${path}.children`, message: `${node.component} 不是容器，放不了 children。` });
    return null;
  }

  if (node.component === 'text') {
    const text = textOf(raw.text);
    if (text === '') {
      issues.push({ path: `${path}.text`, message: 'text 组件要带 text。' });
      return null;
    }
    if (text.length > SURFACE_LIMITS.text) {
      issues.push({ path: `${path}.text`, message: `一段文字最多 ${SURFACE_LIMITS.text} 字 —— 更长的请拆成几段。` });
      return null;
    }
    node.text = text;
    const detail = textOf(raw.detail);
    if (detail !== '') node.detail = detail.slice(0, SURFACE_LIMITS.text);
  }

  if (node.component === 'button' || node.component === 'chip') {
    const label = textOf(raw.label);
    if (label === '') {
      issues.push({ path: `${path}.label`, message: `${node.component} 要有 label（按钮上写什么）。` });
      return null;
    }
    node.label = label.slice(0, 40);
    const action = raw.action === undefined ? undefined : parseAction(raw.action, `${path}.action`, issues);
    if (action !== undefined) node.action = action;
    if (node.component === 'button' && action === undefined) {
      issues.push({ path: `${path}.action`, message: 'button 必须带 action —— 点下去什么都不做的按钮是坏的。' });
      return null;
    }
    const detail = textOf(raw.detail);
    if (detail !== '') node.detail = detail.slice(0, SURFACE_LIMITS.text);
  }

  if (node.component === 'kv') {
    const items = raw.items;
    if (!Array.isArray(items) || items.length === 0) {
      issues.push({ path: `${path}.items`, message: 'kv 要带 items，至少一对 {label, value}。' });
      return null;
    }
    const parsed: Array<{ label: string; value: string }> = [];
    for (const [i, item] of items.entries()) {
      if (!isObject(item)) {
        issues.push({ path: `${path}.items[${i}]`, message: '每一对都得是 {label, value} 对象。' });
        return null;
      }
      const label = textOf(item.label);
      const value = textOf(item.value);
      if (label === '' || value === '') {
        issues.push({ path: `${path}.items[${i}]`, message: 'label 和 value 都不能是空的。' });
        return null;
      }
      parsed.push({ label: label.slice(0, 40), value: value.slice(0, 120) });
    }
    node.items = parsed;
  }

  if (node.component === 'element-ref') {
    const elementId = textOf(raw.elementId);
    if (elementId === '') {
      issues.push({ path: `${path}.elementId`, message: 'element-ref 要带 elementId：指向画布上的哪个元素。' });
      return null;
    }
    node.elementId = elementId;
    const detail = textOf(raw.detail);
    if (detail !== '') node.detail = detail.slice(0, SURFACE_LIMITS.text);
  }

  if (node.component === 'card') {
    const title = textOf(raw.text);
    if (title !== '') node.text = title.slice(0, 80);
  }

  return node;
}

/**
 * 把模型交上来的东西变成一张能画的卡。
 *
 * 校验通过 ≠ 元素 id 一定存在：`element-ref` 指向的元素可能已经被删了。
 * 那是**渲染时**的事（渲染成「这个元素不在了」），不是结构错误 ——
 * 拒绝整张卡只会让用户连别的部分都看不到。
 */
export function parseSurface(raw: unknown): SurfaceResult {
  const issues: SurfaceIssue[] = [];
  if (!isObject(raw)) {
    return { ok: false, issues: [{ path: 'surface', message: 'surface 得是一个对象。' }] };
  }

  const rawComponents = raw.components;
  if (!Array.isArray(rawComponents) || rawComponents.length === 0) {
    return { ok: false, issues: [{ path: 'components', message: 'components 得是一个非空数组。' }] };
  }
  if (rawComponents.length > SURFACE_LIMITS.components) {
    return {
      ok: false,
      issues: [
        {
          path: 'components',
          message: `一张卡最多 ${SURFACE_LIMITS.components} 个组件（现在是 ${rawComponents.length} 个）—— 太多了，挑重点。`,
        },
      ],
    };
  }

  const components: SurfaceComponent[] = [];
  const ids = new Set<string>();
  for (const [index, item] of rawComponents.entries()) {
    const node = parseComponent(item, index, issues);
    if (node === null) continue;
    if (ids.has(node.id)) {
      issues.push({ path: `components[${index}].id`, message: `id「${node.id}」重复了 —— 引用会指到不确定的那一个。` });
      continue;
    }
    ids.add(node.id);
    components.push(node);
  }
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, MAX_ISSUES) };

  const root = textOf(raw.root);
  if (root === '') {
    return { ok: false, issues: [{ path: 'root', message: 'root 要写根组件的 id。' }] };
  }
  if (!ids.has(root)) {
    return { ok: false, issues: [{ path: 'root', message: `root 指向的「${root}」不在 components 里。` }] };
  }

  const byId = new Map(components.map((node) => [node.id, node]));
  for (const [index, node] of components.entries()) {
    for (const child of node.children ?? []) {
      if (!byId.has(child)) {
        issues.push({
          path: `components[${index}].children`,
          message: `「${node.id}」引用了不存在的「${child}」。`,
        });
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues: issues.slice(0, MAX_ISSUES) };

  const surface: Surface = { root, components };
  const title = textOf(raw.title);
  if (title !== '') surface.title = title.slice(0, 60);

  const walked = walkSurface(surface);
  const reached = new Set(walked.map(({ node }) => node.id));
  const orphans = components.filter((node) => !reached.has(node.id));
  if (orphans.length > 0) {
    return {
      ok: false,
      issues: [
        {
          path: 'components',
          message: `这些组件没人引用，渲染时看不见：${orphans
            .slice(0, 5)
            .map((node) => `「${node.id}」`)
            .join('、')}。要么挂到某个容器的 children 里，要么删掉。`,
        },
      ],
    };
  }

  const tooDeep = walked.find(({ depth }) => depth > SURFACE_LIMITS.depth);
  if (tooDeep !== undefined) {
    return {
      ok: false,
      issues: [
        {
          path: 'components',
          message: `嵌套太深了（「${tooDeep.node.id}」在第 ${tooDeep.depth} 层，上限 ${SURFACE_LIMITS.depth} 层）。`,
        },
      ],
    };
  }

  return { ok: true, surface };
}