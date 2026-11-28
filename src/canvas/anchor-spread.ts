import {
  getElementBounds,
  isConnector,
  type AnchorSide,
  type Bounds,
  type CanvasElement,
  type ConnectorElement,
  type ElementId,
} from '../types/canvas';
import { sideToward } from './reroute';
import { projectOntoOutline } from './outline';

/**
 * 同一条边上挂了好几条线的时候，让它们分散开。
 *
 * 为什么需要它：锚点只有「上/下/左/右的中点」四个位置。一个父节点连三个
 * 孩子、而且三个孩子都在正下方时，三条线全部从「下边中点」同一个点出发，
 * 视觉上挤成一束，看上去像一条粗线。**这不是数据错了，是渲染少了这一步。**
 *
 * 分散范围刻意比整条边窄（`SPREAD_RATIO`）：贴到角上的线和相邻边的线
 * 会撞在一起，比挤在中间还难看。
 */
export const SPREAD_RATIO = 0.6;

/** 返回这一条边上的第 `index` 个（共 `count` 个）落点。count 为 1 时就是中点。 */
export function spreadPoint(
  bounds: Bounds,
  side: AnchorSide,
  index: number,
  count: number,
): { x: number; y: number } {
  const midX = bounds.x + bounds.width / 2;
  const midY = bounds.y + bounds.height / 2;
  if (count <= 1) {
    return side === 'top'
      ? { x: midX, y: bounds.y }
      : side === 'bottom'
        ? { x: midX, y: bounds.y + bounds.height }
        : side === 'left'
          ? { x: bounds.x, y: midY }
          : { x: bounds.x + bounds.width, y: midY };
  }
  const safeIndex = Math.max(0, Math.min(count - 1, Math.floor(index)));
  // -0.5 … +0.5 之间均分，再乘上「只占这条边的一部分」
  const ratio = (safeIndex + 1) / (count + 1) - 0.5;
  const offset = ratio * SPREAD_RATIO;
  switch (side) {
    case 'top':
      return { x: midX + bounds.width * offset, y: bounds.y };
    case 'bottom':
      return { x: midX + bounds.width * offset, y: bounds.y + bounds.height };
    case 'left':
      return { x: bounds.x, y: midY + bounds.height * offset };
    case 'right':
    default:
      return { x: bounds.x + bounds.width, y: midY + bounds.height * offset };
  }
}

export interface ConnectorEnds {
  start: { x: number; y: number };
  end: { x: number; y: number };
  /** 起点挂在哪条边上 —— 折线要知道「从右边出就得横着出」 */
  fromSide: AnchorSide;
  /** 终点挂在哪条边上 */
  toSide: AnchorSide;
}

function sideOf(anchor: AnchorSide | undefined): 'explicit' | 'auto' {
  return anchor === undefined || anchor === 'auto' ? 'auto' : 'explicit';
}

function centerOf(bounds: Bounds): { x: number; y: number } {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

/**
 * 这一端到底挂哪条边。
 *
 * **默认永远跟着几何走**：从自己的盒心朝对方盒心射一条线，先撞到哪条边就是
 * 哪条边。写死的 anchor 不参与 —— 用户拖着方框挪到别处之后，原来那条边
 * 已经背对着对方了，照着它画的结果就是线从框背后绕出来、箭头斜着扎进去
 * （用户报的就是这个）。
 *
 * 唯一的例外是**用户亲手拖过这条线**（`style.manualRoute`）：那是明确的意图，
 * 写着哪条边就哪条边，盒子再动也不改 —— 不然拖完线一松手就被几何纠正回去，
 * 看着像拖动没生效。
 */
function resolvedSide(
  anchor: AnchorSide | undefined,
  manual: boolean,
  box: Bounds,
  other: Bounds,
): AnchorSide {
  if (manual && sideOf(anchor) === 'explicit') return anchor as AnchorSide;
  // 两个盒心重合时没有方向可言，退回「上下」这个稳妥的默认
  return sideToward(box, centerOf(other)) ?? 'bottom';
}

function boundsOf(el: CanvasElement, lookup: (id: ElementId) => CanvasElement | undefined): Bounds {
  return getElementBounds(el, lookup);
}

/**
 * 给每条连线算出两个端点，同一条边上的多条线会自动分散。
 * 端点元素找不到时**不返回这一条**，让渲染层用自己的兜底（画在原点的那个
 * 行为是既有的，改它会影响别的测试）。
 */
export function assignEndpoints(
  connectors: readonly ConnectorElement[],
  lookup: (id: ElementId) => CanvasElement | undefined,
): Map<ElementId, ConnectorEnds> {
  interface Slot {
    connectorId: ElementId;
    which: 'start' | 'end';
    side: AnchorSide;
    /** 同一个元素同一侧一起排序时用的坐标（另一端的中心，沿边的方向） */
    sortKey: number;
  }

  const slots: Slot[] = [];
  const resolved = new Map<ElementId, { fromEl: CanvasElement; toEl: CanvasElement; fromSide: AnchorSide; toSide: AnchorSide }>();

  for (const connector of connectors) {
    if (connector.from.kind !== 'element' || connector.to.kind !== 'element') continue;
    const fromEl = lookup(connector.from.elementId);
    const toEl = lookup(connector.to.elementId);
    if (fromEl === undefined || toEl === undefined) continue;
    if (isConnector(fromEl) || isConnector(toEl)) continue;

    const fromBox = boundsOf(fromEl, lookup);
    const toBox = boundsOf(toEl, lookup);
    const manual = connector.style?.manualRoute === true;
    const fromSide = resolvedSide(connector.from.anchor, manual, fromBox, toBox);
    const toSide = resolvedSide(connector.to.anchor, manual, toBox, fromBox);

    resolved.set(connector.id, { fromEl, toEl, fromSide, toSide });
    const vertical = fromSide === 'top' || fromSide === 'bottom';
    slots.push({
      connectorId: connector.id,
      which: 'start',
      side: fromSide,
      sortKey: vertical ? toBox.x + toBox.width / 2 : toBox.y + toBox.height / 2,
    });
    const toVertical = toSide === 'top' || toSide === 'bottom';
    slots.push({
      connectorId: connector.id,
      which: 'end',
      side: toSide,
      sortKey: toVertical ? fromBox.x + fromBox.width / 2 : fromBox.y + fromBox.height / 2,
    });
  }

  const groups = new Map<string, Slot[]>();
  for (const slot of slots) {
    const info = resolved.get(slot.connectorId);
    if (info === undefined) continue;
    const elementId = slot.which === 'start' ? info.fromEl.id : info.toEl.id;
    const key = `${elementId}\u0000${slot.side}`;
    const list = groups.get(key);
    if (list === undefined) groups.set(key, [slot]);
    else list.push(slot);
  }

  const points = new Map<string, { x: number; y: number }>();
  for (const [key, list] of groups) {
    const [elementId, side] = key.split('\u0000') as [ElementId, AnchorSide];
    const info = resolved.get(list[0]!.connectorId);
    if (info === undefined) continue;
    const element = lookup(elementId);
    if (element === undefined) continue;
    const bounds = boundsOf(element, lookup);
    const sorted = [...list].sort((a, b) => a.sortKey - b.sortKey || a.connectorId.localeCompare(b.connectorId));
    for (const [index, slot] of sorted.entries()) {
      // 椭圆/菱形这类形状，包围盒上的点落在形状外面 —— 收回到轮廓上，
      // 不然线进来以后箭头悬在空白里（用户说的「箭头出去了」）。
      const point = projectOntoOutline(bounds, element, spreadPoint(bounds, side, index, sorted.length));
      points.set(`${slot.connectorId}\u0000${slot.which}`, point);
    }
  }

  const result = new Map<ElementId, ConnectorEnds>();
  for (const connector of connectors) {
    const start = points.get(`${connector.id}\u0000start`);
    const end = points.get(`${connector.id}\u0000end`);
    if (start === undefined || end === undefined) continue;
    const info = resolved.get(connector.id);
    if (info === undefined) continue;
    result.set(connector.id, { start, end, fromSide: info.fromSide, toSide: info.toSide });
  }
  return result;
}