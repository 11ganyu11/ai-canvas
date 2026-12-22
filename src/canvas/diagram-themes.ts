import { isConnector, isGeometric, type CanvasElement, type CanvasStoreApi, type ConnectorElement, type ElementId, type ElementStyle, type PatchOp } from '../types/canvas';

/** 计算连线图表中每个节点的层级（depth）、出度、入度与所属一级分支索引（branch）。 */
export function analyzeTreeHierarchy(elements: readonly CanvasElement[]): {
  depthOf: Map<ElementId, number>;
  branchOf: Map<ElementId, number>;
  indeg: Map<ElementId, number>;
  outdeg: Map<ElementId, number>;
  connectors: ConnectorElement[];
  isMindmap: boolean;
} {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const indeg = new Map<ElementId, number>();
  const outdeg = new Map<ElementId, number>();
  const children = new Map<ElementId, ElementId[]>();
  const connectors: ConnectorElement[] = [];

  for (const el of elements) {
    if (!isConnector(el)) continue;
    connectors.push(el);
    const from = el.from.kind === 'element' ? el.from.elementId : null;
    const to = el.to.kind === 'element' ? el.to.elementId : null;
    if (from === null || to === null || from === to) continue;
    if (!byId.has(from) || !byId.has(to)) continue;
    indeg.set(to, (indeg.get(to) ?? 0) + 1);
    outdeg.set(from, (outdeg.get(from) ?? 0) + 1);
    const list = children.get(from);
    if (list === undefined) children.set(from, [to]);
    else list.push(to);
  }

  const depthOf = new Map<ElementId, number>();
  const branchOf = new Map<ElementId, number>();
  const isMindmap = connectors.length > 0 &&
    connectors.filter(c => c.style.arrowEnd === false).length * 2 >= connectors.length;

  const roots = elements.filter(
    (el) => isGeometric(el) && (indeg.get(el.id) ?? 0) === 0 && (children.get(el.id)?.length ?? 0) > 0,
  );
  const queue: ElementId[] = [];
  for (const r of roots) {
    depthOf.set(r.id, 0);
    queue.push(r.id);
  }

  let head = 0;
  let branchSeq = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    const d = depthOf.get(id) ?? 0;
    const kids = [...(children.get(id) ?? [])].sort((a, b) => {
      const ea = byId.get(a);
      const eb = byId.get(b);
      if (ea === undefined || eb === undefined || !isGeometric(ea) || !isGeometric(eb)) return 0;
      return ea.y - eb.y || ea.x - eb.x;
    });
    for (const kid of kids) {
      if (depthOf.has(kid)) continue;
      depthOf.set(kid, d + 1);
      if (d === 0) {
        branchOf.set(kid, branchSeq);
        branchSeq += 1;
      } else if (branchOf.has(id)) {
        branchOf.set(kid, branchOf.get(id)!);
      }
      queue.push(kid);
    }
  }

  return { depthOf, branchOf, indeg, outdeg, connectors, isMindmap };
}

type Paint = { fill: string; stroke: string; color: string };
const paint = (fill: string, stroke: string, color: string): Paint => ({ fill, stroke, color });

export interface DiagramTheme {
  id: string;
  name: string;
  root: Paint;
  step: Paint;
  decision: Paint;
  end: Paint;
  note: Paint;
  branches: Paint[];
  line: string;
  radius: number;
  weight: number;
}

export const DIAGRAM_THEMES: readonly DiagramTheme[] = [
  {
    id: 'slate', name: '经典石板', radius: 10, weight: 1.25, line: '#8496ae',
    root: paint('#1e293b', '#0f172a', '#ffffff'),
    step: paint('#ffffff', '#cbd5e1', '#1e293b'),
    decision: paint('#f9f6f0', '#cbb58c', '#5c4523'),
    end: paint('#f1f5fb', '#b4c6df', '#1e3a5f'),
    note: paint('#fff6cf', '#e4ca80', '#774917'),
    branches: [paint('#f1f5fb','#b4c6df','#1e3a5f'), paint('#f1f7f5','#aed1c6','#1f4e43'),
      paint('#f4f3fa','#c2bddf','#3b3366'), paint('#f9f6f0','#d8c7a8','#5c4523')],
  },
  {
    id: 'grove', name: '松林', radius: 18, weight: 1.5, line: '#518878',
    root: paint('#15584a', '#12493e', '#ffffff'),
    step: paint('#e8f6ef', '#7bb7a3', '#174d40'),
    decision: paint('#fcf5d9', '#c4a34d', '#624b10'),
    end: paint('#bfe7d8', '#479983', '#104435'),
    note: paint('#f0f5d8', '#b1c575', '#455723'),
    branches: [paint('#dbf2e6','#66aa8f','#185443'), paint('#e8f1cc','#9fb558','#445716'),
      paint('#d8f0f1','#629ca0','#174d52'), paint('#ffedcd','#d4a059','#724513')],
  },
  {
    id: 'sunset', name: '落日陶土', radius: 6, weight: 1.5, line: '#b57761',
    root: paint('#a93f29', '#90331f', '#ffffff'),
    step: paint('#fff3e5', '#e6ab82', '#713c25'),
    decision: paint('#ffdb99', '#cc862b', '#6e3b07'),
    end: paint('#f9d0c0', '#c96d56', '#7b2b22'),
    note: paint('#fff0c5', '#e7b45b', '#723e1c'),
    branches: [paint('#ffdcc6','#d98c61','#803b19'), paint('#ffeac0','#d9a43d','#74410f'),
      paint('#fce0e1','#cc807e','#712f42'), paint('#eae4ce','#aa9c72','#584825')],
  },
  {
    id: 'iris', name: '鸢尾花园', radius: 24, weight: 1.5, line: '#9176bc',
    root: paint('#6945aa', '#593799', '#ffffff'),
    step: paint('#f3edff', '#b69be6', '#4c3278'),
    decision: paint('#ffe5f0', '#d980ac', '#81395c'),
    end: paint('#e1d6ff', '#9573df', '#45238a'),
    note: paint('#fce7f4', '#dc9dc3', '#74345a'),
    branches: [paint('#e9ddff','#a288d2','#4b327d'), paint('#ffe0ef','#da91b8','#7b2b5d'),
      paint('#e0e9ff','#92a5e0','#304978'), paint('#d9f2ed','#72aea4','#1d544b')],
  },
  {
    id: 'blueprint', name: '工程蓝图', radius: 2, weight: 1.75, line: '#287db7',
    root: paint('#075492', '#003c71', '#ffffff'),
    step: paint('#eff8ff', '#438dc1', '#0e4474'),
    decision: paint('#dcf6fd', '#1395aa', '#075161'),
    end: paint('#146a9c', '#095d89', '#ffffff'),
    note: paint('#e2f5fe', '#6fb0d2', '#104d6d'),
    branches: [paint('#d5ebff','#4f92cb','#113d70'), paint('#d3f1f4','#469da6','#124c54'),
      paint('#e2e8ff','#808fc5','#314579'), paint('#d0e5ec','#5e93a9','#204464')],
  },
  {
    id: 'ink', name: '黑白印刷', radius: 0, weight: 2, line: '#555555',
    root: paint('#202020', '#707070', '#ffffff'),
    step: paint('#ffffff', '#414141', '#222222'),
    decision: paint('#ededed', '#272727', '#151515'),
    end: paint('#424242', '#707070', '#ffffff'),
    note: paint('#f7f7f7', '#787878', '#222222'),
    branches: [paint('#e7e7e7','#555555','#1c1c1c'), paint('#f7f7f7','#777777','#222222')],
  },
];

export function diagramThemeById(id?: string) {
  return DIAGRAM_THEMES.find(t => t.id === id);
}

export function commonTheme(elements: readonly CanvasElement[]) {
  const id = elements[0]?.style.diagramTheme;
  return id && elements.every(el => el.style.diagramTheme === id) ? diagramThemeById(id) : undefined;
}

type Hierarchy = ReturnType<typeof analyzeTreeHierarchy>;

export function themeStyle(el: CanvasElement, theme: DiagramTheme, graph: Hierarchy): ElementStyle {
  const base = { diagramTheme: theme.id };
  const depth = graph.depthOf.get(el.id);
  const branchId = isConnector(el) && el.to.kind === 'element' ? el.to.elementId : el.id;
  const index = graph.branchOf.get(branchId) ?? 0;
  const branch = theme.branches[index % theme.branches.length]!;
  if (isConnector(el)) {
    return { ...base, stroke: graph.isMindmap ? branch.stroke : theme.line, strokeWidth: theme.weight + 0.25 };
  }
  if (el.type === 'text') {
    // 有底色的文本标签随主题配色，普通文字仍然透明。
    return el.style.fill && el.style.fill !== 'transparent'
      ? { ...base, ...theme.step, cornerRadius: Math.min(8, theme.radius) }
      : { ...base, color: theme.step.color };
  }
  if (el.type === 'note') return { ...base, ...theme.note, cornerRadius: Math.min(14, theme.radius), strokeWidth: theme.weight };
  const end = graph.indeg.has(el.id) && !graph.outdeg.has(el.id);
  let swatch = theme.step;
  if (el.shape === 'diamond') swatch = theme.decision;
  else if (depth === 0) swatch = theme.root;
  else if (graph.isMindmap && depth === 1) swatch = branch;
  else if (graph.isMindmap && depth !== undefined) swatch = { ...theme.step, stroke: branch.stroke };
  else if (end) swatch = theme.end;
  const rectangular = el.shape === 'rect' || el.shape === 'rounded';
  return { ...base, ...swatch, strokeWidth: theme.weight, ...(rectangular ? { cornerRadius: theme.radius } : {}) };
}

/** 局部套用时带上选中节点之间的连线，不改变通向其他节点的线。 */
export function themeTargets(elements: readonly CanvasElement[], selection: readonly ElementId[]) {
  if (!selection.length) return elements;
  const ids = new Set(selection);
  return elements.filter(el => ids.has(el.id) || (isConnector(el) &&
    el.from.kind === 'element' && el.to.kind === 'element' && ids.has(el.from.elementId) && ids.has(el.to.elementId)));
}

export function themedElements(elements: readonly CanvasElement[], targets: readonly CanvasElement[], theme: DiagramTheme) {
  const graph = analyzeTreeHierarchy(elements);
  const ids = new Set(targets.map(el => el.id));
  return elements.map(el => {
    if (!ids.has(el.id)) return el;
    const changes = themeStyle(el, theme, graph);
    if (Object.entries(changes).every(([key, value]) => el.style[key as keyof ElementStyle] === value)) return el;
    return { ...el, style: { ...el.style, ...changes } };
  });
}

/** 只提交实际变化的样式，整图超过普通工具批量上限时也只占一步撤销。 */
export function applyDiagramTheme(store: CanvasStoreApi, theme: DiagramTheme, selection: readonly ElementId[]): number {
  const elements = store.listElements();
  const next = themedElements(elements, themeTargets(elements, selection), theme);
  const actor = store.getActor();
  const createdAt = new Date().toISOString();
  const ops: PatchOp[] = [];
  next.forEach((el, i) => {
    const before = elements[i]!;
    if (el === before) return;
    const after = { ...el, meta: { ...el.meta, updatedBy: actor, updatedAt: createdAt } };
    ops.push({ kind: 'update', before, after });
  });
  if (ops.length) store.applyUserPatch({
    id: 'theme-' + (globalThis.crypto?.randomUUID?.() ?? Date.now() + '-' + Math.random().toString(36).slice(2)),
    source: 'user', actor, ops, createdAt,
    summary: `应用「${theme.name}」主题 · ${ops.length} 个元素`,
  });
  return ops.length;
}
