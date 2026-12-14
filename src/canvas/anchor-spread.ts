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
/**
 * 判断显式锚点方向与目标盒子是否「正向相对」（目标确实落在该边外侧，而非背向）。
 * 例如 `anchor === 'right'` 时，目标左边缘在起点右边缘右侧（容差 8px）即算正向。
 */
function anchorFacesTarget(anchor: AnchorSide, box: Bounds, other: Bounds): boolean {
  const tol = 8;
  switch (anchor) {
    case 'right':
      return other.x >= box.x + box.width - tol;
    case 'left':
      return other.x + other.width <= box.x + tol;
    case 'bottom':
      return other.y >= box.y + box.height - tol;
    case 'top':
      return other.y + other.height <= box.y + tol;
    default:
      return false;
  }
}

function resolvedSide(
  anchor: AnchorSide | undefined,
  manual: boolean,
  routing: ConnectorElement['routing'],
  box: Bounds,
  other: Bounds,
): AnchorSide {
  if (manual && sideOf(anchor) === 'explicit') return anchor as AnchorSide;
  // 圆角折线（elbow）与柔和分支曲线（curve）若显式声明了锚点且目标确实位于该边外侧，直接尊重它，
  // 避免宽扁方框上下跨度大时被射线误拐到顶/底边导致连线穿过中间的兄弟节点。
  if (
    (routing === 'elbow' || routing === 'curve') &&
    sideOf(anchor) === 'explicit' &&
    anchorFacesTarget(anchor as AnchorSide, box, other)
  ) {
    return anchor as AnchorSide;
  }
  // 两个盒心重合时没有方向可言，退回「上下」这个稳妥的默认
  return sideToward(box, centerOf(other)) ?? 'bottom';
}

/**
 * 扇出组方向统一：当同一个父节点发出多条 `elbow` 线，且所有子节点都在父节点的
 * 同一个外侧半平面（例如横向思维导图里所有子节点都在父节点右侧，或竖向流程图里全在下方）时，
 * 整组统一走该主方向（`right → left` / `bottom → top`），避免上下最远的两条被宽扁框拐到顶底边穿框。
 */
function detectFanOutAxis(
  connectors: readonly ConnectorElement[],
  lookup: (id: ElementId) => CanvasElement | undefined,
): Map<ElementId, { fromSide: AnchorSide; toSide: AnchorSide }> {
  const byParent = new Map<ElementId, Array<{ connector: ConnectorElement; fromBox: Bounds; toBox: Bounds }>>();
  for (const connector of connectors) {
    if ((connector.routing !== 'elbow' && connector.routing !== 'curve') || connector.style?.manualRoute === true) {
      continue;
    }
    if (connector.from.kind !== 'element' || connector.to.kind !== 'element') continue;
    const fromEl = lookup(connector.from.elementId);
    const toEl = lookup(connector.to.elementId);
    if (fromEl === undefined || toEl === undefined || isConnector(fromEl) || isConnector(toEl)) continue;
    const list = byParent.get(fromEl.id);
    const item = { connector, fromBox: boundsOf(fromEl, lookup), toBox: boundsOf(toEl, lookup) };
    if (list === undefined) byParent.set(fromEl.id, [item]);
    else list.push(item);
  }

  const overrides = new Map<ElementId, { fromSide: AnchorSide; toSide: AnchorSide }>();
  const tol = 8;
  for (const items of byParent.values()) {
    if (items.length < 2) continue;
    const allRight = items.every((i) => i.toBox.x >= i.fromBox.x + i.fromBox.width - tol);
    const allLeft = items.every((i) => i.toBox.x + i.toBox.width <= i.fromBox.x + tol);
    const allBelow = items.every((i) => i.toBox.y >= i.fromBox.y + i.fromBox.height - tol);
    const allAbove = items.every((i) => i.toBox.y + i.toBox.height <= i.fromBox.y + tol);

    let pair: { fromSide: AnchorSide; toSide: AnchorSide } | null = null;
    if (allRight && !allBelow && !allAbove) pair = { fromSide: 'right', toSide: 'left' };
    else if (allLeft && !allBelow && !allAbove) pair = { fromSide: 'left', toSide: 'right' };
    else if (allBelow && !allRight && !allLeft) pair = { fromSide: 'bottom', toSide: 'top' };
    else if (allAbove && !allRight && !allLeft) pair = { fromSide: 'top', toSide: 'bottom' };

    if (pair !== null) {
      for (const item of items) overrides.set(item.connector.id, pair);
    }
  }
  return overrides;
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
    routing: ConnectorElement['routing'];
    /** 同一个元素同一侧一起排序时用的坐标（另一端的中心，沿边的方向） */
    sortKey: number;
  }

  const fanOut = detectFanOutAxis(connectors, lookup);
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
    const fan = fanOut.get(connector.id);
    const fromSide =
      fan !== undefined ? fan.fromSide : resolvedSide(connector.from.anchor, manual, connector.routing, fromBox, toBox);
    const toSide =
      fan !== undefined ? fan.toSide : resolvedSide(connector.to.anchor, manual, connector.routing, toBox, fromBox);

    resolved.set(connector.id, { fromEl, toEl, fromSide, toSide });
    const vertical = fromSide === 'top' || fromSide === 'bottom';
    slots.push({
      connectorId: connector.id,
      which: 'start',
      side: fromSide,
      routing: connector.routing,
      sortKey: vertical ? toBox.x + toBox.width / 2 : toBox.y + toBox.height / 2,
    });
    const toVertical = toSide === 'top' || toSide === 'bottom';
    slots.push({
      connectorId: connector.id,
      which: 'end',
      side: toSide,
      routing: connector.routing,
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
    // 共干树杈 / 同源曲线扇出：当同元素同侧发出的全部是 elbow 或 curve 起点时，
    // 统一从边正中点出发，避免错位交叉；直线（straight）与入边终点仍按序分散。
    const busOrigin =
      sorted.length > 1 &&
      sorted.every((slot) => slot.which === 'start' && (slot.routing === 'elbow' || slot.routing === 'curve'));
    for (const [index, slot] of sorted.entries()) {
      const rawPoint = busOrigin
        ? spreadPoint(bounds, side, 0, 1)
        : spreadPoint(bounds, side, index, sorted.length);
      // 椭圆/菱形这类形状，包围盒上的点落在形状外面 —— 收回到轮廓上，
      // 不然线进来以后箭头悬在空白里（用户说的「箭头出去了」）。
      const point = projectOntoOutline(bounds, element, rawPoint);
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