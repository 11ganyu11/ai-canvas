import {
  boundsContains,
  boundsDistance,
  boundsIntersect,
  computeDegrees,
  getElementBounds,
  unionBounds,
} from '../../types/canvas';
import type {
  Bounds,
  CanvasElement,
  ConnectorElement,
  ConnectorEndpoint,
  ElementId,
  ElementType,
  Viewport,
} from '../../types/canvas';
import { analyzeCanvas } from '../analysis';
import { toDigest } from '../protocol';
import { queryTerms, scoreElement } from './retriever';
import type {
  CanvasContext,
  CanvasSummary,
  ContextBudget,
  ContextBuilder,
  ElementDigest,
  ElementTreeNode,
  ElementTree,
  NearbyElements,
  SelectedElements,
} from '../protocol';

/* ============================================================== 常量 ==== */

/** 一次注入的最大元素数。 */
export const DEFAULT_MAX_ELEMENTS = 200;
/** 一次注入的最大字符数（粗算 token 用）。 */
export const DEFAULT_MAX_CHARS = 8000;
/** 默认裁剪优先级：前面的先保。 */
export const DEFAULT_STRATEGY: ContextBudget['strategy'] = [
  'selected',
  'connected',
  'viewport',
  'keyword',
  'rest',
];
/**
 * 估算「视口世界矩形」用的画布尺寸。
 *
 * ⚠️ 已知近似：契约里的 `Viewport` 只有 `{x, y, zoom}`，没有画布宽高，
 * 所以数据层算不出真实可见区域。这里按 1280×800 的常见画布倒推，
 * 将来由渲染层把真实尺寸供进来后替换掉。
 */
export const DEFAULT_CANVAS_SIZE = { width: 1280, height: 800 };
/** 超过这个间距就不算「附近」了。 */
export const NEARBY_MAX_DISTANCE = 400;
/** 邻居列表最多几项。 */
export const NEARBY_LIMIT = 12;
/** textDigest 的总长度上限。 */
export const TEXT_DIGEST_MAX_CHARS = 300;
/** 单个元素 digest 里文本的截断长度。 */
export const DIGEST_MAX_TEXT_CHARS = 120;

const TYPES: ElementType[] = ['text', 'shape', 'note', 'connector'];
const RELATION_RANK = { connected: 0, contained: 1, adjacent: 2 } as const;

/* ============================================================ 工具 ==== */

function textOf(el: CanvasElement): string {
  return el.type === 'connector' ? el.label : el.text;
}

/**
 * 关键词桶：按相关度排，不是「谁 z 小谁先来」。
 *
 * 以前这里是整串子串匹配。用户说「把开始那个框删掉」时，整句不是任何元素的
 * 子串，于是这个桶永远空着 —— 裁剪一紧，模型就看不到用户正在说的那个元素。
 * 现在按词打分（见 retriever.ts），文字命中 > id 命中 > 类型名命中。
 */
function keywordRanking(
  elements: readonly CanvasElement[],
  query: string | undefined,
): ElementId[] {
  if (query === undefined) return [];
  const terms = queryTerms(query);
  if (terms.length === 0) return [];

  return elements
    .map((el) => ({ el, score: scoreElement(el, terms) }))
    .filter((scored) => scored.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.el.id < b.el.id ? -1 : a.el.id > b.el.id ? 1 : 0;
    })
    .map((scored) => scored.el.id);
}

/** 从 viewport 反推「可见的世界矩形」。屏幕尺寸由界面通过 setCanvasSize 提供。 */
function visibleWorldRect(viewport: Viewport, canvasSize: { width: number; height: number }): Bounds {
  const zoom = Number.isFinite(viewport.zoom) && viewport.zoom > 0 ? viewport.zoom : 1;
  return {
    x: viewport.x,
    y: viewport.y,
    width: canvasSize.width / zoom,
    height: canvasSize.height / zoom,
  };
}

/** 元素级端点（`{kind:'element'}`）返回元素 id；`{kind:'point'}` 的自由点返回 undefined。 */
function endpointElementId(endpoint: ConnectorEndpoint | undefined): ElementId | undefined {
  return endpoint?.kind === 'element' ? endpoint.elementId : undefined;
}

function buildTextDigest(included: CanvasElement[]): string {
  const joined = included
    .map((el) => textOf(el).trim())
    .filter((t) => t !== '')
    .join(' | ');
  return joined.length > TEXT_DIGEST_MAX_CHARS ? `${joined.slice(0, TEXT_DIGEST_MAX_CHARS)}…` : joined;
}

/* ========================================================= ContextBuilder ==== */

/**
 * 把一张画布压成模型看得懂的 `CanvasContext`。
 *
 * 纯读：不碰 store 的任何状态，不改 doc、不写历史、不动选中态。
 */
export function createContextBuilder(): ContextBuilder {
  // 屏幕尺寸是运行时才知道的（窗口能拖），所以存在闭包里而不是构造参数里。
  // 界面没告诉过我们之前，先用 DEFAULT_CANVAS_SIZE 这个保守近似。
  let canvasSize = { ...DEFAULT_CANVAS_SIZE };
  return {
    setCanvasSize(size): void {
      if (Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0) {
        canvasSize = { width: size.width, height: size.height };
      }
    },
    build({ store, query, budget }): CanvasContext {
      const doc = store.getDoc();
      const elements = doc.elements;
      const byId = new Map<ElementId, CanvasElement>(elements.map((el) => [el.id, el]));
      // 契约里的 lookup 是函数（见 endpointPoint / getElementBounds 的签名），不是 Map。
      const lookup = (id: ElementId): CanvasElement | undefined => byId.get(id);

      const boundsOf = new Map<ElementId, Bounds>();
      for (const el of elements) boundsOf.set(el.id, getElementBounds(el, lookup));

      const degrees = computeDegrees(elements);

      const maxElements = budget?.maxElements ?? DEFAULT_MAX_ELEMENTS;
      const maxChars = budget?.maxChars ?? DEFAULT_MAX_CHARS;
      const strategy: ContextBudget['strategy'] = [...(budget?.strategy ?? DEFAULT_STRATEGY)];

      const selection = store.getSelection();
      const selectedIds = selection.filter((id) => byId.has(id));
      const selectedSet = new Set(selectedIds);

      // 先给每个元素算好 digest：后面的成本估算和输出都用同一份，保证 usedChars 和实际注入量一致。
      const digestOf = new Map<ElementId, ElementDigest>();
      for (const el of elements) {
        digestOf.set(
          el.id,
          toDigest(el, {
            bounds: boundsOf.get(el.id)!,
            degree: degrees.get(el.id) ?? 0,
            maxTextChars: DIGEST_MAX_TEXT_CHARS,
          }),
        );
      }

      // 连线的无向邻接表：nearby 判断 connected、tree 判断父子都要用。
      const neighbours = new Map<ElementId, Set<ElementId>>();
      const addEdge = (a: ElementId, b: ElementId): void => {
        if (!neighbours.has(a)) neighbours.set(a, new Set());
        neighbours.get(a)!.add(b);
      };
      const connectors = elements.filter((el): el is ConnectorElement => el.type === 'connector');
      for (const el of connectors) {
        const from = endpointElementId(el.from);
        const to = endpointElementId(el.to);
        if (from && to && from !== to) {
          addEdge(from, to);
          addEdge(to, from);
        }
      }

      /* ---------------------------------------------------- 1. 挑要注入谁 ---- */

      const worldRect = visibleWorldRect(doc.viewport, canvasSize);

      const buckets: Record<ContextBudget['strategy'][number], ElementId[]> = {
        selected: selectedIds,
        connected: [
          ...new Set(
            selectedIds
              .flatMap((id) => [...(neighbours.get(id) ?? [])])
              .filter((id) => !selectedSet.has(id) && byId.has(id)),
          ),
        ],
        viewport: elements
          .filter(
            (el) =>
              el.type !== 'connector' &&
              !selectedSet.has(el.id) &&
              boundsIntersect(boundsOf.get(el.id)!, worldRect),
          )
          .map((el) => el.id),
        keyword: keywordRanking(elements, query),
        rest: elements.map((el) => el.id),
      };

      const included: ElementId[] = [];
      const includedSet = new Set<ElementId>();
      let usedChars = 0;

      const tryTake = (id: ElementId, forced: boolean): void => {
        if (includedSet.has(id)) return;
        const cost = JSON.stringify(digestOf.get(id)).length;
        if (!forced) {
          if (included.length >= maxElements) return;
          if (usedChars + cost > maxChars) return;
        }
        includedSet.add(id);
        included.push(id);
        usedChars += cost;
      };

      for (const bucket of strategy) {
        // 选中的元素是「用户指过的东西」，永远不裁 —— 其余档位按预算卡。
        const forced = bucket === 'selected';
        for (const id of buckets[bucket] ?? []) {
          if (!forced && included.length >= maxElements) break;
          tryTake(id, forced);
        }
      }

      const includedElements = included.map((id) => byId.get(id)!);
      const droppedElements = Math.max(0, elements.length - included.length);

      /* --------------------------------------------------------- 2. summary ---- */

      const countsByType = Object.fromEntries(TYPES.map((t) => [t, 0])) as Record<ElementType, number>;
      for (const el of elements) countsByType[el.type] += 1;

      const summary: CanvasSummary = {
        canvasId: doc.id,
        title: doc.title,
        elementCount: elements.length,
        countsByType,
        selectedCount: selectedIds.length,
        viewport: { ...doc.viewport },
        contentBounds: elements.length > 0 ? unionBounds(elements, lookup) : null,
        // textDigest 只概括「这次真的注入进去的」元素，被裁掉的内容不许从摘要里漏出去。
        textDigest: buildTextDigest(includedElements),
        truncated: droppedElements > 0,
        droppedCount: droppedElements,
      };

      /* -------------------------------------------------------- 3. selected ---- */

      const internalConnectors: SelectedElements['internalConnectors'] = [];
      for (const el of connectors) {
        const from = endpointElementId(el.from);
        const to = endpointElementId(el.to);
        if (from && to && selectedSet.has(from) && selectedSet.has(to)) {
          internalConnectors.push({
            id: el.id,
            from,
            to,
            label: el.label,
          });
        }
      }

      const selected: SelectedElements = {
        ids: [...selectedIds],
        elements: selectedIds.map((id) => digestOf.get(id)!),
        internalConnectors,
      };

      /* ---------------------------------------------------------- 4. nearby ---- */

      const items: NearbyElements['items'] = [];
      for (const el of elements) {
        if (el.type === 'connector') continue; // 连线是「关系」，不是「邻居」
        if (selectedSet.has(el.id)) continue;
        if (!includedSet.has(el.id)) continue;

        const targetBounds = boundsOf.get(el.id)!;
        let distance = Number.POSITIVE_INFINITY;
        let relation: keyof typeof RELATION_RANK | null = null;

        for (const anchorId of selectedIds) {
          const anchorBounds = boundsOf.get(anchorId)!;
          const d = boundsDistance(anchorBounds, targetBounds);
          if (d < distance) distance = d;

          const candidate: keyof typeof RELATION_RANK =
            neighbours.get(anchorId)?.has(el.id) === true
              ? 'connected'
              : boundsContains(anchorBounds, targetBounds) || boundsContains(targetBounds, anchorBounds)
                ? 'contained'
                : 'adjacent';

          if (relation === null || RELATION_RANK[candidate] < RELATION_RANK[relation]) relation = candidate;
        }

        if (relation === null) continue;
        // connected / contained 多远都保留（那是结构关系）；adjacent 太远就不叫附近了。
        if (relation === 'adjacent' && distance > NEARBY_MAX_DISTANCE) continue;

        items.push({ element: digestOf.get(el.id)!, distance, relation });
      }

      items.sort(
        (a, b) =>
          RELATION_RANK[a.relation] - RELATION_RANK[b.relation] ||
          a.distance - b.distance ||
          (a.element.id < b.element.id ? -1 : 1),
      );

      const nearby: NearbyElements = {
        anchorIds: [...selectedIds],
        items: items.slice(0, NEARBY_LIMIT),
      };

      /* ------------------------------------------------------------ 5. tree ---- */

      const nodes = elements.filter((el) => el.type !== 'connector' && includedSet.has(el.id));
      const nodeIds = new Set(nodes.map((el) => el.id));

      const parentOf = new Map<ElementId, { parentId: ElementId; relation: 'connector' | 'containment' }>();

      // 先记包含关系（谁被谁包住），后面再让连线覆盖 —— 有连线时以连线为准。
      for (const el of nodes) {
        const inner = boundsOf.get(el.id)!;
        const innerArea = inner.width * inner.height;
        // 取**最小的**那个容器：两个框套三个框时，先说谁是父的会被外框抢走，
        // 元素树就变成「所有东西都挂在大标题下面」。
        // 面积一样（完全重合）的不算包含 —— 否则两个框互为父子，链路成环。
        let best: { id: ElementId; area: number } | null = null;
        for (const other of nodes) {
          if (other.id === el.id) continue;
          const outer = boundsOf.get(other.id)!;
          const area = outer.width * outer.height;
          if (area <= innerArea) continue;
          if (!boundsContains(outer, inner)) continue;
          if (best === null || area < best.area) best = { id: other.id, area };
        }
        if (best !== null) parentOf.set(el.id, { parentId: best.id, relation: 'containment' });
      }
      for (const el of connectors) {
        const from = endpointElementId(el.from);
        const to = endpointElementId(el.to);
        if (!from || !to || from === to) continue;
        if (!nodeIds.has(from) || !nodeIds.has(to)) continue;
        parentOf.set(to, { parentId: from, relation: 'connector' });
      }

      const childrenOf = new Map<ElementId, Array<{ id: ElementId; relation: 'connector' | 'containment' }>>();
      for (const [childId, info] of parentOf) {
        if (!childrenOf.has(info.parentId)) childrenOf.set(info.parentId, []);
        childrenOf.get(info.parentId)!.push({ id: childId, relation: info.relation });
      }
      for (const list of childrenOf.values()) {
        list.sort((a, b) => (byId.get(a.id)?.z ?? 0) - (byId.get(b.id)?.z ?? 0));
      }

      let hasCycle = false;
      const buildNode = (
        id: ElementId,
        relation: ElementTreeNode['relation'],
        path: ReadonlySet<ElementId>,
      ): ElementTreeNode => {
        const node: ElementTreeNode = { element: digestOf.get(id)!, relation, children: [] };
        const next = new Set(path);
        next.add(id);
        for (const child of childrenOf.get(id) ?? []) {
          // 回到路径上的节点 = 成环。树表达不了环，剪掉这条边并告知模型。
          if (next.has(child.id)) {
            hasCycle = true;
            continue;
          }
          node.children.push(buildNode(child.id, child.relation, next));
        }
        return node;
      };

      const visited = new Set<ElementId>();
      const markVisited = (node: ElementTreeNode): void => {
        visited.add(node.element.id);
        for (const child of node.children) markVisited(child);
      };

      const roots: ElementTreeNode[] = [];
      for (const el of nodes) {
        if (parentOf.has(el.id)) continue;
        const node = buildNode(el.id, 'root', new Set());
        markVisited(node);
        roots.push(node);
      }
      // 整张图都在环里时一个根都没有 —— 补一个入口，保证没有元素凭空消失。
      for (const el of nodes) {
        if (visited.has(el.id)) continue;
        const node = buildNode(el.id, 'root', new Set());
        markVisited(node);
        roots.push(node);
      }

      const tree: ElementTree = { roots, hasCycle };

      /* ---------------------------------------------------------- 6. budget ---- */

      const contextBudget: ContextBudget = {
        maxElements,
        maxChars,
        usedElements: included.length,
        usedChars,
        droppedElements,
        strategy,
      };

      const describeEnd = (end: ConnectorElement['from']): string =>
        end.kind === 'element' ? end.elementId : `(${Math.round(end.x)},${Math.round(end.y)})`;
      const includedConnectors = connectors
        .filter((el) => includedSet.has(el.id))
        .map((el) => ({
          id: el.id,
          from: describeEnd(el.from),
          to: describeEnd(el.to),
          label: el.label,
        }));

      return {
        summary,
        selected,
        nearby,
        tree,
        budget: contextBudget,
        connectors: includedConnectors,
        analysis: analyzeCanvas(elements),
        visibleBounds: worldRect,
      };
    },
  };
}
