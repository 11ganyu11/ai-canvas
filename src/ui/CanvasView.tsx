import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from 'react';
import { assignEndpoints } from '../canvas/anchor-spread';
import { edgeAttachment, followPoint as followAttachedPoint } from '../canvas/attach';
import {
  arrowHeadAt,
  arrowHeadPath,
  connectorLabelOnPath,
  connectorLabelPoint,
  connectorPath,
  type ConnectorRouting,
} from '../canvas/connector-path';
import { aimAtOutline } from '../canvas/outline';
import { getElementBounds } from '../types/canvas';
import { elementsInRect, normalizeRect } from '../canvas/marquee';
import { RESIZE_HANDLES, resizeBounds, type ResizeHandle } from '../canvas/resize';
import { elementPaintStyle } from '../canvas/element-paint';
import { textStyleOf } from '../canvas/text-style';
import { SNAP_THRESHOLD, snapBounds, snapResize, type SnapGuide } from '../canvas/snap';
import { fitTextBox, worldContentHeight } from '../canvas/text-fit';
import { facingOf, rerouteSides, type RerouteSides } from '../canvas/reroute';
import { screenToWorld, wheelZoomFactor, zoomAt, type Point } from '../canvas/viewport';
import {
  endpointPoint,
  isConnector,
  isGeometric,
  type AnchorSide,
  type CanvasElement,
  type CanvasStoreApi,
  type ConnectorElement,
  type ElementId,
  type GeometricElement,
  type ShapeKind,
  type UpdateElementSpec,
} from '../types/canvas';
import { targetGone } from './element-presence';
import { isSubmitEnter } from './enter-key';
import { canDrag, canResize, doubleClickEdits } from './interaction';
import { creationFor, specAt, type ToolMode } from './tool-mode';
import { DEFAULT_CANVAS_BG, type CanvasBackground } from './canvas-prefs';
import { DrillOutIcon } from './icons';
import { useCanvasState } from './useCanvasState';

interface CanvasViewProps {
  store: CanvasStoreApi;
  /** 鼠标现在干什么 —— 见 `src/ui/tool-mode.ts`。 */
  mode: ToolMode;
  /** 放置模式点完一下之后回调，让 App 把模式切回「选择」。 */
  onPlaced?: () => void;
  /** 双击空白处，把世界坐标交给 App，由它决定放什么。 */
  onQuickAdd?: (world: { x: number; y: number }) => void;
  /**
   * 连线模式下点了一个元素。视图只负责说「点了谁」，
   * 「这一下是选起点还是连起来」由 App 按 `connectIntent` 判断。
   */
  onConnectPick?: (id: ElementId) => void;
  /** 已经选好的起点。视图把它高亮出来，用户才知道第一下点中了没有。 */
  connectFrom?: ElementId | null;
  /** 连线中途点了空白处 —— 放掉已经选好的起点。 */
  onConnectCancel?: () => void;
  /**
   * 右键点了一个元素。视图只回答「点了谁、点在屏幕哪儿」，
   * 「要不要顺手选中它、菜单里放什么」由 App 决定。
   */
  onContextElement?: (id: ElementId, at: { x: number; y: number }) => void;
  /** 右键点在空白处（或者连线之间的空隙）。 */
  onContextBlank?: (at: { x: number; y: number }) => void;
  /**
   * 菜单里选了「编辑文字」时由 App 递进来。视图看到它就把那个元素切进编辑态，
   * 然后立刻用 onEditStarted 报告「已经进去了」—— App 那边把它清掉，
   * 否则下次再点同一个元素（值没变）就不会有反应。
   */
  editTarget?: ElementId | null;
  /** 搜索命中的元素：画一圈虚线标出来，不改任何数据。 */
  foundIds?: ReadonlySet<ElementId>;
  /** 画布背景纹理：点阵（默认）/ 方格 / 纯白。 */
  background?: CanvasBackground;
  /** 项目 ID → 名称映射，用于给已关联子画布的节点渲染下钻角标与提示。 */
  projectNameById?: ReadonlyMap<string, string>;
  /** 点击节点下钻角标时跳转到目标画布。 */
  onOpenLinkedProject?: (projectId: string, sourceElementId: ElementId) => void;
  onEditStarted?: () => void;
}

/**
 * 拖动中的整组包围盒（按这次拖出来的位移平移后）。
 * 吸附要对着「整组的外框」算 —— 对着单个元素算的话，组里靠里的那个
 * 会先吸上，整个组就被拉散了。
 */
function unionOfDrag(
  group: DragState['group'],
  dx: number,
  dy: number,
): { x: number; y: number; width: number; height: number } | null {
  if (group.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of group) {
    minX = Math.min(minX, item.x + dx);
    minY = Math.min(minY, item.y + dy);
    maxX = Math.max(maxX, item.x + dx + item.width);
    maxY = Math.max(maxY, item.y + dy + item.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

interface DragState {
  /** 抓住的那一个（用来判断「点的是谁」）。 */
  id: ElementId;
  /**
   * 跟着一起走的整组。选中了六个再拖其中一个，六个都得动 ——
   * 只动一个的话，多选唯一能做的事就是「批量删」，很反直觉。
   */
  group: Array<{ id: ElementId; x: number; y: number; width: number; height: number }>;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  dx: number;
  dy: number;
  /** 吸附带来的额外偏移（拖到差一点点对齐时自动补上的那几像素）。 */
  snapDx: number;
  snapDy: number;
  guides: SnapGuide[];
}

interface PanState {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
}

/** 连线标签的默认字号（比节点正文轻一档，一眼区分线上标注与实体节点）。样式条里改过就按元素自己的来。 */
const CONNECTOR_LABEL_FONT_SIZE = 11.5;

interface ResizeState {
  id: ElementId;
  handle: ResizeHandle;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  /** 按下那一刻的盒子 —— 位移是相对它算的，不是相对上一个 move。 */
  startBounds: { x: number; y: number; width: number; height: number };
  /** 预览用的盒子。拖动期间只改它，松手才落一次 store。 */
  box: { x: number; y: number; width: number; height: number };
  /** 这一下吸到了谁的对齐线（画出来给用户看）。 */
  guides: SnapGuide[];
  moved: boolean;
}

interface MarqueeState {
  pointerId: number;
  /** 世界坐标 —— 屏幕上画的时候再换算，和元素用同一套坐标。 */
  startWorld: { x: number; y: number };
  currentWorld: { x: number; y: number };
  /** 按住 Shift 时是往已有选中里追加，而不是替换。 */
  additive: boolean;
  /** 松手时要恢复的旧选中 —— Shift 追加用得上。 */
  baseSelection: ElementId[];
}

/**
 * 拖动一条连线：抓的是这条线，改的是两端的 anchor。
 *
 * 不动端点元素、也不动线的几何，只回答「这两头各贴到框的哪条边」——
 * 甩到两个框上方，就是两头都从上面进出。预览靠渲染层把这个 state
 * 覆盖到锚点上，松手才落一次 store（一次拖动 = 一条撤销记录）。
 */
interface LineDragState {
  id: ElementId;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  /** 按下那一刻两端实际贴着的边，没拖动就按它画。 */
  origin: RerouteSides;
  sides: RerouteSides;
  /** 走过阈值没有 —— 没走够就是一次普通点击，不能改写锚点。 */
  moved: boolean;
}

/** 拖动连线时的起步阈值（屏幕像素）：手感上「差一点点算没动」。 */
const LINE_DRAG_THRESHOLD = 4;

/**
 * 把指针捕获到这个节点上 —— 拖出边界之后事件还能回来。
 *
 * `setPointerCapture` 在指针已经不活跃时会抛 `NotFoundError`（手势被打断、
 * 或者事件是程序造出来的）。捕获失败顶多是拖出画布时收不到事件，
 * 不该让整个按下处理中断 —— 那一断用户会觉得「点了没反应」。
 */
/** 鼠标中键。左键 / 右键的判据在 `./interaction`。 */
const MIDDLE_BUTTON = 1;

function capture(node: Element, pointerId: number): void {
  try {
    node.setPointerCapture(pointerId);
  } catch {
    /* 捕获不上就退化成普通拖动，功能还在 */
  }
}

/**
 * 画布渲染层。
 *
 * 两条规矩（docs/CONTRACT.md §2-①）：
 *   1. 元素坐标全是【世界坐标】，屏幕换算只发生在这个文件里（世界层一个 transform 搞定）。
 *   2. 拖动时【不写 store】。每一像素写一次会把撤销栈灌满「移动了 1 像素」，
 *      用户按一次撤销只退回一格就再也退不回去了。所以拖动期间只改本地 state，
 *      松手时才落一次 updateElements —— 一次拖动 = 一条撤销记录。
 */
/**
 * 哪些形状需要 SVG 轮廓。
 *
 * 矩形 / 圆角矩形 / 椭圆不用：`border-radius` 就能画，而且边框不会被裁掉。
 * 其余四种（菱形、三角形、六边形、圆柱）用 CSS 画不出来，只能上 SVG。
 *
 * `preserveAspectRatio="none"` + `viewBox 0 0 100 100` 让这些坐标变成百分比：
 * 图形被拉成 160×80 还是 300×120，轮廓都跟着变形，不用重算。
 * 描边一律带 `vector-effect: non-scaling-stroke`，否则拉开之后线会跟着变粗。
 */
const SHAPE_OUTLINES: Partial<Record<ShapeKind, ReactElement>> = {
  // 菱形、三角形、六边形均使用 C¹ 切线连续微圆角路径，消除生硬尖角，与圆角矩形卡片保持统一现代质感。
  diamond: (
    <path
      d="M 44,8 Q 50,2 56,8 L 92,44 Q 98,50 92,56 L 56,92 Q 50,98 44,92 L 8,56 Q 2,50 8,44 Z"
      vectorEffect="non-scaling-stroke"
    />
  ),
  triangle: (
    <path
      d="M 46.7,10.4 Q 50,4 53.3,10.4 L 93.7,89.6 Q 97,96 90.4,96 L 9.6,96 Q 3,96 6.3,89.6 Z"
      vectorEffect="non-scaling-stroke"
    />
  ),
  hexagon: (
    <path
      d="M 30,3 L 70,3 Q 75,3 77.3,7.7 L 95.7,45.3 Q 98,50 95.7,54.7 L 77.3,92.3 Q 75,97 70,97 L 30,97 Q 25,97 22.7,92.3 L 4.3,54.7 Q 2,50 4.3,45.3 L 22.7,7.7 Q 25,3 30,3 Z"
      vectorEffect="non-scaling-stroke"
    />
  ),
  cylinder: (
    <>
      <path
        d="M 2,15 A 48,11 0 0 1 98,15 V 85 A 48,11 0 0 1 2,85 Z"
        vectorEffect="non-scaling-stroke"
      />
      {/* 顶盖叠一层极淡阴影椭圆 + 前弧线，呈现立体磨砂圆柱质感 */}
      <ellipse className="cv-shape-cap" cx="50" cy="15" rx="48" ry="11" vectorEffect="non-scaling-stroke" />
      <path className="cv-shape-arc" d="M 2,15 A 48,11 0 0 0 98,15" vectorEffect="non-scaling-stroke" />
    </>
  ),
};

export function CanvasView({
  store,
  mode,
  onPlaced,
  onQuickAdd,
  onConnectPick,
  connectFrom = null,
  onConnectCancel,
  onContextElement,
  onContextBlank,
  editTarget,
  onEditStarted,
  foundIds,
  background = DEFAULT_CANVAS_BG,
  projectNameById,
  onOpenLinkedProject,
}: CanvasViewProps) {
  const { doc, selection } = useCanvasState(store);
  const viewport = doc.viewport;
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [pan, setPan] = useState<PanState | null>(null);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [resize, setResize] = useState<ResizeState | null>(null);
  const [lineDrag, setLineDrag] = useState<LineDragState | null>(null);
  const [editing, setEditing] = useState<ElementId | null>(null);
  // 连线标签的编辑框走**屏幕坐标**的普通 input（不用 foreignObject：
  // 那里面 autoFocus 不生效、React 的 onBlur/onKeyDown 也挂不上）。
  const [labelEdit, setLabelEdit] = useState<{ id: ElementId; left: number; top: number } | null>(null);
  /** 按 Esc 时标记放弃，onBlur 收到后跳过提交 —— 与 cancelLabelEdit 保持同一套机制。 */
  const cancelTextEdit = useRef(false);
  const cancelLabelEdit = useRef(false);

  // 菜单递进来的「编辑文字」。连线没有可编辑的文字，所以这里挡一道。
  useEffect(() => {
    if (editTarget === null || editTarget === undefined) return;
    const target = store.getElement(editTarget);
    if (target !== undefined && isGeometric(target)) {
      cancelTextEdit.current = false;
      setEditing(editTarget);
    } else if (target !== undefined && isConnector(target)) {
      // 右键「编辑文字」点的是连线：落在它的包围盒中心（标签一般就在附近）。
      const box = getElementBounds(target, lookup);
      setLabelEdit({
        id: target.id,
        left: (box.x + box.width / 2 - viewport.x) * viewport.zoom,
        top: (box.y + box.height / 2 - viewport.y) * viewport.zoom,
      });
    }
    onEditStarted?.();
  }, [editTarget, store, onEditStarted]);

  // 滚轮缩放必须用原生监听器：React 的 onWheel 是被动的，preventDefault() 不生效，
  // 结果就是缩放的同时页面还在滚。
  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;

    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const current = store.getDoc().viewport;
      // 一格大约 8%（见 viewport.ts 的 WHEEL_ZOOM_SPEED）。早先是 22%，
      // 滚三下就从 100% 冲到 190%，想停在 110% 做不到。
      store.setViewport(zoomAt(current, point, current.zoom * wheelZoomFactor(event.deltaY, event.ctrlKey)));
    };

    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [store]);

  // 指针在画布外面松开时，画布上的 onPointerUp 收不到 —— 手势状态会永远卡住：
  // 选框挂在屏幕上不走、is-marquee 类下不来、下一次点击行为也怪。
  // 抓不到指针（capture() 里那个 try 兜住的失败）时特别容易这样。
  //
  // 这里只【清状态】不提交改动：漏掉的那一次拖动就当没发生。
  // 提交留给真正的 onPointerUp —— 否则一次松手会被两边各提交一遍，多出一条重复记录。
  useEffect(() => {
    function release(): void {
      setDrag(null);
      setPan(null);
      setResize(null);
      setMarquee(null);
      setLineDrag(null);
    }
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  // 正在编辑的那个元素被删掉了（另一个标签页、撤销、或者导入换了内容）：
  // 编辑态必须收掉。它不挂在任何元素上，看不见也点不到 —— 留着的话
  // 画布上的点击全被那个 textarea 吃掉，看起来就是「画布卡死了」。
  useEffect(() => {
    const alive = (id: ElementId): boolean => store.getElement(id) !== undefined;
    if (targetGone(editing, alive)) setEditing(null);
    if (targetGone(labelEdit?.id ?? null, alive)) setLabelEdit(null);
  }, [doc, editing, labelEdit, store]);

  // 文字装不下就把框放高。
  //
  // 用 layout effect：改完立刻重排，用户不会看到「先溢出一下再跳回来」。
  // 依赖只看 doc.elements —— 平移/缩放（只改 doc.viewport）和选中态、拖动预览
  // 都不该触发 DOM Range 测量与强制同步重排。
  //
  // 只看文本元素。图形上的文字是标签，框是用户画的形状，不该被几个字撑变形。
  const zoomRef = useRef(doc.viewport.zoom);
  zoomRef.current = doc.viewport.zoom;
  useLayoutEffect(() => {
    const root = viewportRef.current;
    if (root === null) return;
    const patches: UpdateElementSpec[] = [];
    for (const el of doc.elements) {
      if (el.type !== 'text' || el.autoSize === false) continue;
      const node = root.querySelector<HTMLElement>(`[data-element-id="${el.id}"] .cv-el-text`);
      if (node === null) continue;
      // 不能用 scrollHeight：容器是 overflow:visible 的定高盒子，Chrome 在这种
      // 情况下报的 scrollHeight 会明显偏小（实测 61 个字要 57px，它说 45px），
      // 结果就是框长了一点但还在溢出。Range 量的是真实排版出来的行盒外接矩形，
      // 和容器高矮无关，才是「这段文字在这个宽度下要多高」。
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(node);
      const padding =
        (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0);
      // 量出来的高度是**屏幕像素**（画布是 scale(zoom) 缩放出来的），
      // 直接写进 height 等于把缩放乘进世界坐标：800% 下量 40px 就存成 320px，
      // 下次再量又涨 —— 越缩放框越长。除回 zoom 才是世界坐标。
      // padding 是 CSS 值（getComputedStyle 给的是未缩放的布局值），不用除。
      const contentHeight = worldContentHeight(
        range.getBoundingClientRect().height,
        zoomRef.current,
        padding,
      );
      const next = fitTextBox(
        { x: el.x, y: el.y, width: el.width, height: el.height },
        contentHeight,
      );
      if (next.height !== el.height) patches.push({ id: el.id, patch: { height: next.height } });
    }
    // 一次性提交：三个文本框同时溢出就是一条记录，不是三条。
    if (patches.length > 0) store.updateElements(patches, 'system');
  }, [doc.elements, store]);

  const selected = new Set(selection);
  const elementById = new Map(doc.elements.map((el) => [el.id, el]));
  const lookup = (id: ElementId): CanvasElement | undefined => elementById.get(id);
  const dragById = drag === null ? null : new Map(drag.group.map((entry) => [entry.id, entry]));

  const connectors = doc.elements.filter(isConnector);
  // 端点被删掉的连线交给 `endpointPoint` 的既有兜底（画在原点），
  // `assignEndpoints` 会主动跳过它们。
  // 改大小时元素只是「预览」，store 里的盒子要松手才变。连线端点若仍按
  // 旧盒子算，拖动过程和松手后就是两套几何（用户看到的「停下之后线不是
  // 停下时的位置」）。把预览盒子直接喂给同一个求端点的函数，两边算法一致。
  // 拖动、改大小都要这样看：**这一帧的盒子**而不是 store 里的盒子。
  // 少一个都不行 —— 直线要朝框心求交（aimAtOutline），端点按新盒子算、
  // 求交却按旧盒子算的话，线在拖动过程中会离开框，松手才「啪」地跳回来。
  const lookupForRender = (id: ElementId): GeometricElement | undefined => {
    const base = elementById.get(id);
    if (base === undefined || !isGeometric(base)) return undefined;
    if (resize !== null && resize.id === id) return { ...base, ...resize.box };
    if (drag !== null && dragById !== null) {
      const item = dragById.get(id);
      if (item !== undefined) {
        return { ...base, x: item.x + drag.dx + drag.snapDx, y: item.y + drag.dy + drag.snapDy };
      }
    }
    return base;
  };
  // 拖动连线时的实时预览：把 lineDrag 算出来的边先盖到锚点上，再走同一套
  // 求端点/画路径的算法。**不写 store** —— 每一像素写一次，撤销栈就全是
  // 「改了个锚点」，用户按十次撤销都退不回拖动之前。
  const drawnConnectors =
    lineDrag === null
      ? connectors
      : connectors.map((connector) => {
          if (connector.id !== lineDrag.id) return connector;
          if (connector.from.kind !== 'element' || connector.to.kind !== 'element') return connector;
          return {
            ...connector,
            // 预览期间要按拖出来的边走，不然「几何优先」会立刻把它纠正回去
            style: { ...connector.style, manualRoute: true },
            from: { ...connector.from, anchor: lineDrag.sides.from },
            to: { ...connector.to, anchor: lineDrag.sides.to },
          };
        });
  const ends = assignEndpoints(drawnConnectors, lookupForRender);
  // 端点挂哪条边与端点坐标共用同一帧盒子计算结果，避免重复跑第二遍 assignEndpoints。
  const sideEnds = ends;
  const fallbackEnds = (connector: ConnectorElement): { start: Point; end: Point } => ({
    start: endpointPoint(connector.from, lookupForRender),
    end: endpointPoint(connector.to, lookupForRender),
  });
  const shapes = doc.elements.filter((el): el is GeometricElement => !isConnector(el));

  function commitText(el: CanvasElement, raw: string): void {    const text = raw.replace(/\s+$/, '');
    if (isConnector(el)) {
      if (text !== el.label) store.updateElements([{ id: el.id, patch: { label: text } }], 'user');
      return;
    }
    // 文本和便签不允许空 —— 和工具的校验规则一致，否则用户能把元素擦成看不见的幽灵。
    if (text === '') return;
    if (text !== el.text) store.updateElements([{ id: el.id, patch: { text } }], 'user');
  }

  function selectElement(event: ReactPointerEvent, id: ElementId): void {
    event.stopPropagation();
    const current = store.getSelection();
    if (event.shiftKey) {
      store.setSelection(current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
    } else if (!current.includes(id)) {
      store.setSelection([id]);
    }
  }

  /**
   * 按住一条连线往别处甩 —— 改的是两端贴在框的哪条边。
   *
   * 为什么不是「拖整条线到某个位置」：连线没有自己的位置，它的几何完全
   * 由两端的 anchor 决定（契约 §2-①）。能拖的只有「从哪条边出去」。
   */
  function beginLineDrag(event: ReactPointerEvent<SVGPathElement>, connector: ConnectorElement): void {
    if (mode !== 'select') return;
    selectElement(event, connector.id);
    // 右键是菜单、中键是平移 —— 都不该顺手改线头。
    if (!canDrag(event.button)) return;
    // 有一头是固定坐标：那一头没有 anchor 可写，拖了也没处落账。
    if (connector.from.kind !== 'element' || connector.to.kind !== 'element') return;
    // 端点元素被删了时 `assignEndpoints` 会跳过这一条，也就没有「原来的边」可退。
    const resolved = ends.get(connector.id);
    if (resolved === undefined) return;
    capture(event.currentTarget, event.pointerId);
    const origin: RerouteSides = { from: facingOf(resolved.fromSide), to: facingOf(resolved.toSide) };
    setLineDrag({
      id: connector.id,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      origin,
      sides: origin,
      moved: false,
    });
  }

  function beginDrag(event: ReactPointerEvent<HTMLDivElement>, el: GeometricElement): void {
    if (editing === el.id) return;
    // 只有左键是「拖动这个元素」。
    // 中键在元素上按下要平移（这里【不能 stopPropagation】，让它冒到容器上由
    // beginPan 接住）；右键是开菜单 —— 右键按下也进拖动的话，手抖 1px 就把
    // 元素挪进撤销栈，菜单还没弹出来画布已经变了。
    if (!canDrag(event.button)) return;
    // 连线模式下，点元素是「选端点」而不是「拖动它」。
    // 交给 App 去判断这一下是选起点、还是和上一个起点连起来。
    if (mode === 'connect') {
      event.stopPropagation();
      onConnectPick?.(el.id);
      return;
    }
    // 其余非选择模式下不碰元素：让事件冒到容器上，交给平移。
    // 手里拿着「矩形」的时候在元素上按下又拖动，用户想要的是挪画布，不是移动那个元素。
    if (mode !== 'select') return;
    selectElement(event, el.id);
    // 走 capture() 而不是直接 setPointerCapture：指针已经不活跃时后者会抛，
    // 抛出去就把后面的 setDrag 一起跳过了 —— 现象是「按下元素完全没反应」，
    // 而控制台只报一句 NotFoundError，看不出是拖动坏了。
    capture(event.currentTarget, event.pointerId);
    // selectElement 已经把选中定下来了，这里照着它建组：
    // 被抓住的那个一定在里面（点一个没选中的元素时它就是唯一选中）。
    const ids = store.getSelection();
    const group = (ids.includes(el.id) ? ids : [el.id])
      .map((id) => store.getElement(id))
      .filter((item): item is GeometricElement => item !== undefined && isGeometric(item))
      .map((item) => ({ id: item.id, x: item.x, y: item.y, width: item.width, height: item.height }));
    setDrag({
      id: el.id,
      group: group.length === 0 ? [{ id: el.id, x: el.x, y: el.y, width: el.width, height: el.height }] : group,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      dx: 0,
      dy: 0,
      snapDx: 0,
      snapDy: 0,
      guides: [],
    });
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = (event.clientX - drag.startClientX) / viewport.zoom;
    const dy = (event.clientY - drag.startClientY) / viewport.zoom;
    const snap = snapDrag(drag, dx, dy);
    setDrag({ ...drag, dx, dy, snapDx: snap.dx, snapDy: snap.dy, guides: snap.guides });
  }

  /**
   * 拖到一半时算吸附：拿「如果现在松手会在哪」这个盒子去比别的元素。
   *
   * 阈值跟着缩放走 —— 手感应该是「差三四个屏幕像素就吸」，
   * 世界坐标里的距离得除以 zoom 才是它。
   */
  function snapDrag(
    current: DragState,
    dx: number,
    dy: number,
  ): { dx: number; dy: number; guides: SnapGuide[] } {
    const moving = unionOfDrag(current.group, dx, dy);
    if (moving === null) return { dx: 0, dy: 0, guides: [] };
    const groupIds = new Set(current.group.map((item) => item.id));
    const targets = store
      .listElements()
      .filter((el): el is GeometricElement => isGeometric(el) && !groupIds.has(el.id))
      .map((el) => ({ x: el.x, y: el.y, width: el.width, height: el.height }));
    return snapBounds(moving, targets, SNAP_THRESHOLD / viewport.zoom);
  }


  function endDrag(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag(null);

    // 取整，否则拖一下画布上就全是 137.4218753 这种坐标。
    // 整组共用同一个取整后的位移 —— 各自取整会让它们之间的相对距离
    // 在拖完之后悄悄变一两个像素。
    const movedX = Math.round(drag.dx + drag.snapDx);
    const movedY = Math.round(drag.dy + drag.snapDy);
    // 一格都没动就别产生 patch —— 否则撤销栈里全是「什么都没发生」。
    if (movedX === 0 && movedY === 0) return;
    const specs: UpdateElementSpec[] = drag.group.map((item) => ({
      id: item.id,
      patch: { x: Math.round(item.x + movedX), y: Math.round(item.y + movedY) },
    }));
    // 写死坐标的端点如果原来就贴在被拖的框上，就属于那个框：顺手改写成
    // 「挂在元素上」。不改的话，松手那一刻数据里还是老坐标，线会跳回原地 ——
    // 拖动过程中跟得好好的，一松手反而跑了，比不跟更让人懵。
    const attachedTo = (point: { x: number; y: number }): { id: ElementId; side: AnchorSide } | null => {
      let best: { id: ElementId; side: AnchorSide; distance: number } | null = null;
      for (const item of drag.group) {
        const hit = edgeAttachment(point, item);
        if (hit === null) continue;
        if (best === null || hit.distance < best.distance) {
          best = { id: item.id, side: hit.side, distance: hit.distance };
        }
      }
      return best === null ? null : { id: best.id, side: best.side };
    };
    for (const element of store.listElements()) {
      if (!isConnector(element)) continue;
      const fromHit = element.from.kind === 'point' ? attachedTo(element.from) : null;
      const toHit = element.to.kind === 'point' ? attachedTo(element.to) : null;
      if (fromHit === null && toHit === null) continue;
      specs.push({
        id: element.id,
        patch: {
          ...(fromHit === null
            ? {}
            : { from: { kind: 'element' as const, elementId: fromHit.id, anchor: fromHit.side } }),
          ...(toHit === null
            ? {}
            : { to: { kind: 'element' as const, elementId: toHit.id, anchor: toHit.side } }),
        },
      });
    }
    store.updateElements(specs, 'user');
  }

  /**
   * 右键。**一定要 preventDefault** —— 不然浏览器自己的菜单会盖在我们的上面，
   * 用户看到的是「复制图片地址」而不是「删除」。
   */
  function contextAt(event: ReactMouseEvent<Element>, id: ElementId | null): void {
    if (editing !== null) return;
    event.preventDefault();
    if (id === null) onContextBlank?.({ x: event.clientX, y: event.clientY });
    else onContextElement?.(id, { x: event.clientX, y: event.clientY });
  }

  function beginPan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (editing !== null) return;

    // 中键拖动 = 平移画布，不管现在手里拿着什么工具。
    //
    // 这是 Figma / Excalidraw 的通用手势：想挪一下视角，不必先按 H 换到平移工具、
    // 挪完再换回来 —— 那两下切换比平移本身还费事。
    // 放在所有模式分支之前，所以「手里拿着矩形」时中键拖动也是平移，不会掉出一个矩形。
    if (event.button === MIDDLE_BUTTON) {
      // 不 preventDefault 的话 Windows 会出「自动滚屏」那个十字箭头。
      event.preventDefault();
      startPan(event);
      return;
    }

    // 放置模式：点一下，元素落在鼠标底下。落点用世界坐标算 ——
    // 屏幕坐标只在渲染层换算，别的层一律不碰（契约 §2-①）。
    if (creationFor(mode) !== null) {
      const rect = event.currentTarget.getBoundingClientRect();
      const at = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        viewport,
      );
      const spec = specAt(mode, at);
      if (spec !== null) store.createElements([spec], 'user');
      onPlaced?.();
      return;
    }

    // 连线模式：点空白处 = 改主意了，把选好的起点放掉。
    // 不这么写的话用户会被卡住：选了一半发现点错了，只能按 Esc。
    if (mode === 'connect') {
      onConnectCancel?.();
      return;
    }

    // 选择模式：拖空白处是框选，不是平移。
    //
    // 这里【先不改选中】—— 用户可能只是点了一下空白想取消选中，也可能要拖一个框。
    // 分不清的时候什么都不做，等松手时按「拖没拖动」决定（见 endPan）。
    if (mode === 'select') {
      const rect = event.currentTarget.getBoundingClientRect();
      const at = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        viewport,
      );
      capture(event.currentTarget, event.pointerId);
      setMarquee({
        pointerId: event.pointerId,
        startWorld: at,
        currentWorld: at,
        additive: event.shiftKey,
        baseSelection: [...selection],
      });
      return;
    }

    startPan(event);
  }

  /** 开始平移。中键和「平移」工具共用这一段，免得两份状态初始化慢慢跑偏。 */
  function startPan(event: ReactPointerEvent<HTMLDivElement>): void {
    capture(event.currentTarget, event.pointerId);
    setPan({
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
    });
  }

  /**
   * 按下某个控制点，开始改大小。
   *
   * 只对「恰好选中一个几何元素」出现控制点：多选时改大小要先想清楚
   * 「以谁为基准缩放」，那是另一件事，不该顺手做掉。
   */
  /** 改大小时可以和谁对齐：除了自己以外的所有几何元素。 */
  function resizeSnapTargets(selfId: ElementId): Array<{ x: number; y: number; width: number; height: number }> {
    return store
      .listElements()
      .filter((el): el is GeometricElement => isGeometric(el) && el.id !== selfId)
      .map((el) => ({ x: el.x, y: el.y, width: el.width, height: el.height }));
  }

  function beginResize(
    event: ReactPointerEvent<HTMLSpanElement>,
    handle: ResizeHandle,
    el: GeometricElement,
  ): void {
    // 只有左键是改大小：中键按在手柄上应该是平移画布，
    // 右键应该是开菜单 —— 钻进改大小之后两种操作都没了。
    if (!canResize(event.button)) return;
    // 不拦住的话这一下会冒到容器上，被当成「拖空白框选」。
    event.stopPropagation();
    capture(event.currentTarget, event.pointerId);
    const bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
    setResize({
      id: el.id,
      handle,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBounds: bounds,
      box: bounds,
      guides: [],
      moved: false,
    });
  }

  function movePan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (lineDrag !== null && lineDrag.pointerId === event.pointerId) {
      const travelled = Math.hypot(
        event.clientX - lineDrag.startClientX,
        event.clientY - lineDrag.startClientY,
      );
      // 没走够就是一次点击（用户只是想把这条线选中），别把锚点改了。
      if (!lineDrag.moved && travelled < LINE_DRAG_THRESHOLD) return;
      const connector = store.getElement(lineDrag.id);
      if (connector === undefined || !isConnector(connector)) return;
      const fromEl = connector.from.kind === 'element' ? lookupForRender(connector.from.elementId) : undefined;
      const toEl = connector.to.kind === 'element' ? lookupForRender(connector.to.elementId) : undefined;
      if (fromEl === undefined || toEl === undefined) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const at = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        viewport,
      );
      const sides = rerouteSides(
        { x: fromEl.x, y: fromEl.y, width: fromEl.width, height: fromEl.height },
        { x: toEl.x, y: toEl.y, width: toEl.width, height: toEl.height },
        at,
        // 落点正好压在盒子中心时没有方向，保持上一帧的边 —— 不能退回 origin，
        // 否则鼠标划过中心的那一帧线会突然弹回去。
        lineDrag.sides,
      );
      setLineDrag({ ...lineDrag, sides, moved: true });
      return;
    }
    if (resize !== null && resize.pointerId === event.pointerId) {
      // 拖着手柄按 Delete（或别的窗口把它删了）：元素没了就别再算尺寸，
      // 松手时 updateElements 会整批拒绝，抛一个没人接的异常。
      if (store.getElement(resize.id) === undefined) {
        setResize(null);
        return;
      }
      const zoom = viewport.zoom;
      const dx = (event.clientX - resize.startClientX) / zoom;
      const dy = (event.clientY - resize.startClientY) / zoom;
      // Shift 是【每次 move 现读】的，不是按下时记下来的 ——
      // 用户常常是拖到一半才想起来要锁比例。
      const raw = resizeBounds(resize.startBounds, resize.handle, dx, dy, {
        keepAspect: event.shiftKey,
      });
      // 按住 Shift 锁比例时不吸 —— 比例一被吸动就不再是那个比例了。
      const snapped = event.shiftKey
        ? { box: raw, guides: [] }
        : snapResize(raw, resize.handle, resizeSnapTargets(resize.id), SNAP_THRESHOLD / zoom);
      setResize((current) =>
        current === null ? null : { ...current, box: snapped.box, guides: snapped.guides, moved: true },
      );
      return;
    }
    if (marquee !== null && marquee.pointerId === event.pointerId) {
      const rect = event.currentTarget.getBoundingClientRect();
      const at = screenToWorld(
        { x: event.clientX - rect.left, y: event.clientY - rect.top },
        viewport,
      );
      setMarquee((current) => (current === null ? null : { ...current, currentWorld: at }));
      return;
    }
    if (!pan || pan.pointerId !== event.pointerId) return;
    const zoom = viewport.zoom;
    store.setViewport({
      x: pan.originX - (event.clientX - pan.startClientX) / zoom,
      y: pan.originY - (event.clientY - pan.startClientY) / zoom,
      zoom,
    });
  }

  function endPan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (lineDrag !== null && lineDrag.pointerId === event.pointerId) {
      const { id, sides, origin, moved } = lineDrag;
      setLineDrag(null);
      // 点了一下就松手 = 只是选中，不改任何东西（也就不会进撤销栈）。
      if (!moved) return;
      if (sides.from === origin.from && sides.to === origin.to) return;
      const connector = store.getElement(id);
      if (connector === undefined || !isConnector(connector)) return;
      const patch: UpdateElementSpec['patch'] = {};
      if (connector.from.kind === 'element') patch.from = { ...connector.from, anchor: sides.from };
      if (connector.to.kind === 'element') patch.to = { ...connector.to, anchor: sides.to };
      // 记下「这条线是人手拖过的」：之后盒子挪位置，这条线仍然走这里。
      patch.style = { ...connector.style, manualRoute: true };
      store.updateElements([{ id, patch }], 'user');
      return;
    }
    if (resize !== null && resize.pointerId === event.pointerId) {
      const { id, box, startBounds, moved } = resize;
      setResize(null);
      if (!moved) return;
      const unchanged =
        box.x === startBounds.x &&
        box.y === startBounds.y &&
        box.width === startBounds.width &&
        box.height === startBounds.height;
      // 一格没动就不产生 patch —— 和拖动元素同一个道理，
      // 否则撤销栈里会多出一条「什么都没改」的记录。
      if (unchanged) return;
      const patch = { x: box.x, y: box.y, width: box.width, height: box.height };
      const target = store.getElement(id);
      // 拖到一半元素没了（Delete / 协作端删掉）：这一下就当没发生。
      if (target === undefined) return;
      // 手动定过尺寸就关掉自动长高 —— 不然用户把框拉矮，它下一次渲染就弹回去，
      // 看着像「改大小坏了」。想恢复自动，删了重画一个就行。
      const spec =
        target?.type === 'text'
          ? { id, patch: { ...patch, autoSize: false } }
          : { id, patch };
      // 顺手把「本来就是贴着这个框的固定点端点」改写成挂在元素上 ——
      // 不改的话，拖完之后它仍然是死的，下次改大小又只剩它不动。
      const nearEdge = (point: { x: number; y: number }): AnchorSide | null => {
        const b = startBounds;
        const sides: Array<[AnchorSide, number]> = [
          ['left', Math.abs(point.x - b.x)],
          ['right', Math.abs(point.x - (b.x + b.width))],
          ['top', Math.abs(point.y - b.y)],
          ['bottom', Math.abs(point.y - (b.y + b.height))],
        ];
        const nearest = sides.reduce((best, item) => (item[1] < best[1] ? item : best));
        return nearest[1] > 8 ? null : nearest[0];
      };
      const rewires: UpdateElementSpec[] = [];
      for (const el of store.listElements()) {
        if (!isConnector(el)) continue;
        const fromSide = el.from.kind === 'point' ? nearEdge(el.from) : null;
        const toSide = el.to.kind === 'point' ? nearEdge(el.to) : null;
        if (fromSide === null && toSide === null) continue;
        rewires.push({
          id: el.id,
          patch: {
            ...(fromSide === null ? {} : { from: { kind: 'element', elementId: id, anchor: fromSide } }),
            ...(toSide === null ? {} : { to: { kind: 'element', elementId: id, anchor: toSide } }),
          },
        });
      }
      store.updateElements([spec, ...rewires], 'user');
      return;
    }
    if (marquee !== null && marquee.pointerId === event.pointerId) {
      const box = normalizeRect(marquee.startWorld, marquee.currentWorld);
      setMarquee(null);
      if (box.width <= 0 && box.height <= 0) {
        // 点了一下没拖动 = 取消选中。平移模式下不做这件事（那时用户只是想挪视角）。
        if (!marquee.additive) store.setSelection([]);
        return;
      }
      const hits = elementsInRect(doc.elements, box);
      if (marquee.additive) {
        const merged = new Set([...marquee.baseSelection, ...hits]);
        store.setSelection([...merged]);
      } else {
        store.setSelection(hits);
      }
      return;
    }
    if (!pan || pan.pointerId !== event.pointerId) return;
    setPan(null);
  }

  /**
   * 双击空白处 —— 在鼠标底下放一张便签。
   *
   * 只在「选择」模式下生效：手里正拿着矩形的时候双击，用户想的是
   * 放两个矩形，不是被塞一张便签。
   */
  function handleDoubleClick(event: ReactPointerEvent<HTMLDivElement>): void {
    if (mode !== 'select' || editing !== null) return;
    const rect = event.currentTarget.getBoundingClientRect();
    onQuickAdd?.(
      screenToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, viewport),
    );
  }

  const worldStyle: CSSProperties = {
    transform: `translate(${-viewport.x * viewport.zoom}px, ${-viewport.y * viewport.zoom}px) scale(${viewport.zoom})`,
  };

  const marqueeBox = marquee === null ? null : normalizeRect(marquee.startWorld, marquee.currentWorld);

  // 控制点只服务「单选一个几何元素」。连线没有宽高可改（它的位置由两端算出来），
  // 所以选中连线时不出现控制点 —— 给了也拖不动，只会让人以为坏了。
  const resizeTarget: GeometricElement | undefined =
    selection.length === 1
      ? shapes.find((el) => el.id === selection[0])
      : undefined;
  const liveBounds =
    resizeTarget === undefined
      ? null
      : resize !== null && resize.id === resizeTarget.id
        ? resize.box
        : {
            x: resizeTarget.x,
            y: resizeTarget.y,
            width: resizeTarget.width,
            height: resizeTarget.height,
          };
  const handleStyle: CSSProperties | null =
    liveBounds === null
      ? null
      : {
          left: `${(liveBounds.x - viewport.x) * viewport.zoom}px`,
          top: `${(liveBounds.y - viewport.y) * viewport.zoom}px`,
          width: `${liveBounds.width * viewport.zoom}px`,
          height: `${liveBounds.height * viewport.zoom}px`,
        };
  const marqueeScreenStyle: CSSProperties =
    marqueeBox === null
      ? {}
      : {
          left: `${(marqueeBox.x - viewport.x) * viewport.zoom}px`,
          top: `${(marqueeBox.y - viewport.y) * viewport.zoom}px`,
          width: `${marqueeBox.width * viewport.zoom}px`,
          height: `${marqueeBox.height * viewport.zoom}px`,
        };

  return (
    <div
      className={`cv-viewport is-bg-${background} is-mode-${mode}${pan ? ' is-panning' : ''}${marquee !== null ? ' is-marquee' : ''}${lineDrag !== null ? ' is-lining' : ''}`}
      ref={viewportRef}
      onPointerDown={beginPan}
      // 中键的默认动作要拦掉：Windows 的「自动滚屏」十字箭头、Linux 的中键粘贴，
      // 都会在中键按下的瞬间抢走这一下。pointerdown 里 preventDefault 不一定够，
      // 这里再补一道 mousedown（浏览器开始自动滚屏是在 mousedown 的默认动作里）。
      onMouseDown={(event) => {
        if (event.button === MIDDLE_BUTTON) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === MIDDLE_BUTTON) event.preventDefault();
      }}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onContextMenu={(event) => contextAt(event, null)}
      onDoubleClick={handleDoubleClick}
    >
      <div className="cv-world" style={worldStyle}>
        <svg className="cv-connectors">
          {(() => {
            // 为同侧外绕连线（right→right 跨层长边 / left→left 回边）分配无遮挡外道 X 坐标：
            // 扫描纵向区间内所有元素，短跨度走内道、长跨度走外道，避免穿框或双线重叠。
            const bypassById = new Map<ElementId, number>();
            for (const side of ['right', 'left'] as const) {
              const items: Array<{ id: ElementId; minY: number; maxY: number; edgeX: number }> = [];
              for (const connector of drawnConnectors) {
                const s = sideEnds.get(connector.id);
                if (s === undefined || s.fromSide !== side || s.toSide !== side) continue;
                const minY = Math.min(s.start.y, s.end.y);
                const maxY = Math.max(s.start.y, s.end.y);
                let edgeX = side === 'right' ? Math.max(s.start.x, s.end.x) : Math.min(s.start.x, s.end.x);
                for (const shape of shapes) {
                  const box = lookupForRender(shape.id) ?? getElementBounds(shape);
                  if (box.y + box.height > minY - 8 && box.y < maxY + 8) {
                    edgeX = side === 'right' ? Math.max(edgeX, box.x + box.width) : Math.min(edgeX, box.x);
                  }
                }
                items.push({ id: connector.id, minY, maxY, edgeX });
              }
              items.sort((a, b) => (a.maxY - a.minY) - (b.maxY - b.minY));
              const placedLanes: Array<{ minY: number; maxY: number; laneX: number }> = [];
              for (const item of items) {
                const overlapping = placedLanes.filter(
                  (lane) => lane.maxY > item.minY - 12 && lane.minY < item.maxY + 12,
                );
                let laneX = side === 'right' ? item.edgeX + 42 : item.edgeX - 42;
                for (const prev of overlapping) {
                  laneX = side === 'right' ? Math.max(laneX, prev.laneX + 46) : Math.min(laneX, prev.laneX - 46);
                }
                placedLanes.push({ minY: item.minY, maxY: item.maxY, laneX });
                bypassById.set(item.id, laneX);
              }
            }
            return drawnConnectors.map((connector) => {
            // 同一个元素同一条边上挂了好几条线时，端点要沿边分散 ——
            // 否则一个父节点连三个孩子，三条线从同一个点出发，挤成一束。
            // 拖动中用「按拖动后位置算出来的端点」（它挂在新的那条边上），
            // 只把老端点平移过去是不够的 —— 边一换，平移过去的点还留在旧边上。
            const spread = sideEnds.get(connector.id) ?? ends.get(connector.id) ?? fallbackEnds(connector);
            const from = spread.start;
            const to = spread.end;
            // 把「挂在哪条边」也带上：折线得按边的法线进出，否则会沿着
            // 目标框的边框往上爬（看着像连到了角上，还跟边框重合）。
            const sides = sideEnds.get(connector.id);
            // 拖动中，线也要跟着一起走。
            // 元素是「渲染时加偏移」画的（拖动中还没写进 store），
            // 而连线的端点是从 store 的坐标算出来的 —— 两边不同步，
            // 用户看到的就是「选中一堆拖走了，线还留在原地」。
            const dragging = (id: ElementId): boolean =>
              drag !== null && drag.group.some((item) => item.id === id);
            const shift = { x: drag === null ? 0 : drag.dx + drag.snapDx, y: drag === null ? 0 : drag.dy + drag.snapDy };
            // 改大小时元素只是「预览变大」，端点还按 store 里的旧盒子算。
            // **不能按中心位移补**：拖右边把手时中心只挪一半，右边缘却挪满，
            // 于是拖动过程中线慢慢偏离、松手才「啪」地跳到位。
            // 正确做法是看端点挂在哪条边，就把**那条边**的位移补上。
            const resizeShift = (id: ElementId | null, side: AnchorSide | undefined): { x: number; y: number } => {
              if (id === null || resize === null || resize.id !== id) return { x: 0, y: 0 };
              const before = resize.startBounds;
              const now = resize.box;
              const dx =
                side !== undefined && side.includes('e')
                  ? now.x + now.width - (before.x + before.width)
                  : side !== undefined && side.includes('w')
                    ? now.x - before.x
                    : 0;
              const dy =
                side !== undefined && side.includes('s')
                  ? now.y + now.height - (before.y + before.height)
                  : side !== undefined && side.includes('n')
                    ? now.y - before.y
                    : 0;
              return { x: dx, y: dy };
            };
            const fromId = connector.from.kind === 'element' ? connector.from.elementId : null;
            const toId = connector.to.kind === 'element' ? connector.to.elementId : null;
            // 有的连线端点是**固定坐标**（AI 生成时常这样），它天生不跟框走。
            // 只要这个点原来就贴着被改大小那个框的边框，就说明它其实属于那个框：
            // 按预览盒子重新贴边算一次，松手时再把这种端点改写成「挂在元素上」。
            const followPoint = (
              point: { x: number; y: number },
              endpoint: typeof connector.from,
            ): { x: number; y: number } => {
              if (resize === null || endpoint.kind === 'element') return point;
              const b = resize.startBounds;
              const sides: Array<[AnchorSide, number, { x: number; y: number }]> = [
                ['left', Math.abs(point.x - b.x), { x: resize.box.x, y: resize.box.y + resize.box.height / 2 }],
                ['right', Math.abs(point.x - (b.x + b.width)), { x: resize.box.x + resize.box.width, y: resize.box.y + resize.box.height / 2 }],
                ['top', Math.abs(point.y - b.y), { x: resize.box.x + resize.box.width / 2, y: resize.box.y }],
                ['bottom', Math.abs(point.y - (b.y + b.height)), { x: resize.box.x + resize.box.width / 2, y: resize.box.y + resize.box.height }],
              ];
              const nearest = sides.reduce((best, item) => (item[1] < best[1] ? item : best));
              return nearest[1] > 8 ? point : nearest[2];
            };
            // 固定坐标的端点也得跟着走。挂在元素上的端点有「元素挪了多少」这个数，
            // 写死坐标的没有 —— 只能反过来问：这个点原来贴着哪个被拖的框的哪条边。
            // 贴着，就说明它在语义上属于那个框，按那条边重新算一遍坐标。
            const dragFollow = (
              point: { x: number; y: number },
            ): { x: number; y: number } | null => {
              if (drag === null) return null;
              for (const item of drag.group) {
                const moved = {
                  x: item.x + shift.x,
                  y: item.y + shift.y,
                  width: item.width,
                  height: item.height,
                };
                const hit = followAttachedPoint(point, item, moved);
                if (hit !== null) return hit.point;
              }
              return null;
            };
            const fromDelta =
              fromId !== null && dragging(fromId) ? { x: 0, y: 0 } : resizeShift(fromId, sides?.fromSide);
            const toDelta = toId !== null && dragging(toId) ? { x: 0, y: 0 } : resizeShift(toId, sides?.toSide);
            const fromBase =
              connector.from.kind === 'point'
                ? (dragFollow({ x: from.x, y: from.y }) ?? { x: from.x, y: from.y })
                : { x: from.x + fromDelta.x, y: from.y + fromDelta.y };
            const toBase =
              connector.to.kind === 'point'
                ? (dragFollow({ x: to.x, y: to.y }) ?? { x: to.x, y: to.y })
                : { x: to.x + toDelta.x, y: to.y + toDelta.y };
            const fromLifted = followPoint(fromBase, connector.from);
            const toLifted = followPoint(toBase, connector.to);
            // 直线要「冲着框心去」：两端本来都在边中点上，斜着的两个框连起来，
            // 线并不经过目标的中心，箭头就会斜着扎进去。这里在边框上按射线截断，
            // 箭头方向自然就指向框心。折线不这么处理（它最后一段已经在法线上）。
            const straight = connector.routing === 'straight';
            const fromBox = fromId === null ? null : lookupForRender(fromId);
            const toBox = toId === null ? null : lookupForRender(toId);
            const aimedFrom =
              straight && fromBox === null ? fromLifted : (straight ? aimAtOutline(toLifted, fromBox!) ?? fromLifted : fromLifted);
            const aimedTo =
              straight && toBox === null ? toLifted : (straight ? aimAtOutline(aimedFrom, toBox!) ?? toLifted : toLifted);
            const d = connectorPath(aimedFrom, aimedTo, connector.routing as ConnectorRouting, {
              ...(sides === undefined ? {} : { fromSide: sides.fromSide, toSide: sides.toSide }),
              ...(bypassById.has(connector.id) ? { bypassX: bypassById.get(connector.id) } : {}),
              // 有箭头的端要让出边框（箭头身子在尖端后面，顶在边上会被框盖住）。
              // 直线自己已经退到框外了（aimAtCenter），别再沿法线挪一次。
              arrowStart: !straight && connector.style?.arrowStart === true,
              arrowEnd: !straight && connector.style?.arrowEnd !== false,
            });
            // 箭头自己画三角形，不用 <marker>：marker 的视口会把旋转过去的
            // 三角形裁掉一半（真机上看到的是「半个箭头」）。
            const arrowEnd = connector.style?.arrowEnd !== false;
            const arrowStart = connector.style?.arrowStart === true;
            // 箭头挂在**画出来的那条线**的端点上（`toLifted` 是这一帧的坐标），
            // 不是 store 里那个端点 —— 拖动中两者差着一个位移，用后者会让箭头
            // 停在原地、和线分家（这正是「拖框时箭头还是老样子」的原因）。
            const endHead =
              arrowEnd && sides !== undefined && !straight
                ? arrowHeadAt(toLifted, sides.toSide)
                : arrowEnd
                  ? arrowHeadPath(d, 'end')
                  : null;
            const startHead =
              arrowStart && sides !== undefined && !straight
                ? arrowHeadAt(fromLifted, sides.fromSide)
                : arrowStart
                  ? arrowHeadPath(d, 'start')
                  : null;
            const arrowFill = connector.style?.stroke;
            // 标签贴在**真正画出来的那条线**上（沿路径走一半再让开），
            // 不能只取两端的中点 —— 折线绕开时中点会落在空地上，
            // 用户看到的是一句「否」飘在画布中央，不知道它属于哪条线。
            // 标签默认让开 12px。但线从框边出来时，12px 可能正好落在框里
            // （用户原话：「线段之间有字体的话，他会跟框粘在一起」）——
            // 依次试更远的位置，挑第一个不压在任何一个元素上的。
            const labelPoint = (offset: number, along = 0.5) =>
              connectorLabelOnPath(d, offset, along) ??
              connectorLabelPoint(fromLifted, toLifted, offset, connector.routing as ConnectorRouting);
            let label = labelPoint(0);
            // 没有标签文字时跳过避让扫描；有标签时优先居中骑在线上（配白底胶囊干净遮线），
            // 只在撞到节点框时沿路径微调，避免在窄缝里歪到一边压线或贴框。
            const labelFontSize = connector.style?.fontSize ?? CONNECTOR_LABEL_FONT_SIZE;
            let labelBoxW = 0;
            let labelBoxH = 0;
            if (connector.label !== '') {
              let textW = 0;
              for (const ch of connector.label) {
                textW += /[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u.test(ch)
                  ? labelFontSize * 1.05
                  : labelFontSize * 0.62;
              }
              // 上下留足 ~7px 擦线呼吸缝、左右留 ~6px，避免竖线紧顶文字顶部显得局促。
              labelBoxW = Math.max(22, Math.ceil(textW + 12));
              labelBoxH = Math.ceil(labelFontSize * 1.35 + 10);
              const halfW = labelBoxW / 2 + 3;
              const halfH = labelBoxH / 2 + 3;
              const hitsElement = (point: { x: number; y: number }): boolean =>
                shapes.some((other) => {
                  const box = getElementBounds(other);
                  return (
                    point.x + halfW > box.x &&
                    point.x - halfW < box.x + box.width &&
                    point.y + halfH > box.y &&
                    point.y - halfH < box.y + box.height
                  );
                });
              let placed = false;
              for (const offset of [0, 14, -14, 24]) {
                for (const along of [0.5, 0.42, 0.58, 0.32, 0.68]) {
                  const candidate = labelPoint(offset, along);
                  if (!hitsElement(candidate)) {
                    label = candidate;
                    placed = true;
                    break;
                  }
                }
                if (placed) break;
              }
            }
            const active = selected.has(connector.id);
            return (
              <g key={connector.id}>
                <path
                  className="cv-connector-hit"
                  d={d}
                  onPointerDown={(event) => {
                    // 放置模式下不抢这一下：用户指的是「在这里放东西」，
                    // stopPropagation 会让容器收不到，点了没反应。
                    // 选择模式下按住线拖动 = 改它两端的进出边（见 beginLineDrag）。
                    if (mode === 'select') beginLineDrag(event, connector);
                  }}
                  onDoubleClick={(event) => {
                    // 连线上的字也能改：之前只有元素能双击，标签是「看得见改不了」。
                    if (mode !== 'select') return;
                    event.stopPropagation();
                    setLabelEdit({
                      id: connector.id,
                      left: (label.x - viewport.x) * viewport.zoom,
                      top: (label.y - viewport.y) * viewport.zoom,
                    });
                  }}
                  onContextMenu={(event) => {
                    event.stopPropagation();
                    contextAt(event, connector.id);
                  }}
                />
                <path
                  className={[
                    active ? 'cv-connector is-selected' : 'cv-connector',
                    lineDrag?.id === connector.id ? 'is-lining' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  d={d}
                  // 线色、粗细、虚实都来自 ElementStyle —— 之前这几个字段在契约里
                  // 有、渲染层从来不读，等于「存了但看不见」（v2.19 踩过同样的坑）。
                  style={{
                    stroke: connector.style?.stroke,
                    strokeWidth: connector.style?.strokeWidth,
                    strokeDasharray:
                      connector.style?.strokeStyle === 'dashed'
                        ? '7 5'
                        : connector.style?.strokeStyle === 'dotted'
                          ? '1.5 4'
                          : undefined,
                  }}
                />
                {
                  // 有方向的线才画箭头。`arrowEnd: false` 表示「只是关联」——
                  // 组织结构图、分类归属、思维导图分支都该是这样。
                }
                {startHead !== null && (
                  <path
                    className={active ? 'cv-connector-arrow is-selected' : 'cv-connector-arrow'}
                    d={startHead}
                    style={{ fill: arrowFill }}
                  />
                )}
                {endHead !== null && (
                  <path
                    className={active ? 'cv-connector-arrow is-selected' : 'cv-connector-arrow'}
                    d={endHead}
                    style={{ fill: arrowFill }}
                  />
                )}
                {connector.label !== '' && labelEdit?.id !== connector.id && (
                  // 无框断线标注：只用画布底色轻轻擦断背后的线段，一眼区分线上过程文字与实体节点框。
                  <g className="cv-connector-label-group">
                    <rect
                      className="cv-connector-label-bg"
                      x={label.x - labelBoxW / 2}
                      y={label.y - labelBoxH / 2}
                      width={labelBoxW}
                      height={labelBoxH}
                      rx={3}
                    />
                    <text
                      className={active ? 'cv-connector-label is-selected' : 'cv-connector-label'}
                      // 连线标签的字号也归样式条管（用户要求能改）。
                      fontSize={labelFontSize}
                      x={label.x}
                      y={label.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                    >
                      {connector.label}
                    </text>
                  </g>
                )}
              </g>
            );
          });
          })()}
        </svg>

        {shapes.map((el) => {
          const active = selected.has(el.id);
          const offset = drag !== null && drag.group.some((item) => item.id === el.id) ? drag : null;
          // 正在改大小就用预览的盒子画 —— 拖动期间不能写 store（会把撤销栈灌满），
          // 所以预览只能靠这里覆盖，等松手才落一次 updateElements。
          const preview = resize !== null && resize.id === el.id ? resize.box : null;
          const className = [
            'cv-el',
            `cv-el-${el.type}`,
            el.type === 'shape' ? `cv-el-shape-${el.shape}` : '',
            active ? 'is-selected' : '',
            connectFrom === el.id ? 'is-connect-source' : '',
            foundIds?.has(el.id) === true ? 'is-found' : '',
            editing === el.id ? 'is-editing' : '',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <div
              key={el.id}
              className={className}
              data-element-id={el.id}
              style={{
                left: (preview?.x ?? el.x) + (offset?.dx ?? 0) + (offset?.snapDx ?? 0),
                top: (preview?.y ?? el.y) + (offset?.dy ?? 0) + (offset?.snapDy ?? 0),
                width: preview?.width ?? el.width,
                height: preview?.height ?? el.height,
                zIndex: el.z,
                transform: el.rotation === 0 ? undefined : `rotate(${el.rotation}deg)`,
                // 样式字段（fill / stroke / strokeWidth / cornerRadius / opacity）在契约里
                // 一直都有，但只有内联写出来才看得见。菱形等 SVG 轮廓图形只挂 CSS 变量，
                // 不写外层 background/border/borderRadius，避免外层透出矩形方框。
                ...elementPaintStyle(el.style, {
                  svgShape: el.type === 'shape' && SHAPE_OUTLINES[el.shape] !== undefined,
                }),
                ...(el.style?.cornerRadius === undefined ||
                (el.type === 'shape' && SHAPE_OUTLINES[el.shape] !== undefined)
                  ? {}
                  : { borderRadius: el.style.cornerRadius }),
                ...(el.style?.opacity === undefined ? {} : { opacity: el.style.opacity }),
              }}
              onPointerDown={(event) => beginDrag(event, el)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onContextMenu={(event) => {
                event.stopPropagation();
                contextAt(event, el.id);
              }}
              onDoubleClick={(event) => {
                event.stopPropagation();
                // 非选择模式下双击是「再放一个」，不该顺手进编辑态 ——
                // 进去之后画布上所有点击都被那个 textarea 吃掉，像卡死。
                if (!doubleClickEdits(mode)) return;
                cancelTextEdit.current = false;
                setEditing(el.id);
              }}
            >
              {el.type === 'shape' && SHAPE_OUTLINES[el.shape] !== undefined && (
                // 菱形/三角形/六边形/圆柱用 SVG 画，不用 CSS clip-path。
                // clip-path 会把边框一起裁掉 —— 160×80 的菱形四角被切掉后，
                // 2px 的边框只在四条边的中点残留几个像素，视觉上等于「没有框」。
                <svg
                  className="cv-shape-body"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {SHAPE_OUTLINES[el.shape]}
                </svg>
              )}
              <div
                className="cv-el-text"
                // 文字样式走内联：字号是世界坐标里的 px，`+` 放大时由
                // `.cv-world` 的 transform 一并缩放，不需要另算。
                style={{
                  // 只在深色底上提亮无填充的文字，保留实际样式和导出颜色。
                  color: el.style?.fill === 'transparent' || (!el.style?.fill && el.type !== 'note')
                    ? `light-dark(${textStyleOf(el.style).color}, oklch(from ${textStyleOf(el.style).color} max(l, 0.82) c h))`
                    : textStyleOf(el.style).color,
                  fontSize: textStyleOf(el.style).fontSize,
                  fontWeight: textStyleOf(el.style).fontWeight,
                  textAlign: textStyleOf(el.style).textAlign,
                }}
                contentEditable={editing === el.id}
                suppressContentEditableWarning
                ref={(node) => {
                  // 只在进入编辑时全选，后续重绘不能打断光标定位或中文输入。
                  if (!node || editing !== el.id || document.activeElement === node) return;
                  node.focus({ preventScroll: true });
                  window.getSelection()?.selectAllChildren(node);
                }}
                onBlur={(event) => {
                  if (editing !== el.id) return;
                  setEditing(null);
                  const cancelled = cancelTextEdit.current;
                  cancelTextEdit.current = false;
                  if (cancelled) return;
                  commitText(el, event.currentTarget.textContent ?? '');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    // Esc 是「放弃」：标记取消、把原文写回 DOM 再失焦，不提交半句话。
                    cancelTextEdit.current = true;
                    event.currentTarget.textContent = el.text;
                    event.currentTarget.blur();
                    return;
                  }
                  if (
                    isSubmitEnter({
                      key: event.key,
                      shiftKey: event.shiftKey,
                      isComposing: event.nativeEvent.isComposing,
                      keyCode: event.keyCode,
                    })
                  ) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
              >
                {el.text}
              </div>
              {el.linkProjectId !== undefined && el.linkProjectId !== '' && editing !== el.id && (() => {
                const targetName = projectNameById?.get(el.linkProjectId);
                const broken = targetName === undefined;
                return (
                  <button
                    type="button"
                    className={`cv-el-link${broken ? ' is-broken' : ''}`}
                    aria-label={broken ? '关联的子画布已删除' : `打开子画布「${targetName}」`}
                    title={
                      broken
                        ? '关联的画布已删除（选中后可在顶部属性栏解除或重新关联）'
                        : `打开子画布「${targetName}」`
                    }
                    onPointerDown={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onOpenLinkedProject?.(el.linkProjectId!, el.id);
                    }}
                  >
                    <DrillOutIcon width={10} height={10} />
                  </button>
                );
              })()}
            </div>
          );
        })}
      </div>
      {/* 选框画在世界层【外面】，用屏幕像素 —— 画在世界层里的话，
          缩放 200% 时那圈 1px 的边会跟着变成 2px，看着像根粗管子。 */}
      {marqueeBox !== null && (marqueeBox.width > 0 || marqueeBox.height > 0) && (
        <div className="cv-marquee" style={marqueeScreenStyle} />
      )}
      {/* 吸附参考线：拖到和谁对齐了，就把那条线画出来。
          也画在屏幕坐标里 —— 世界坐标画的话线宽会跟着缩放变粗。 */}
      {(drag?.guides ?? resize?.guides ?? []).map((guide) => {
        return guide.axis === 'x' ? (
          <div
            key={`${guide.axis}-${guide.at}`}
            className="cv-snap-guide is-x"
            style={{
              left: (guide.at - viewport.x) * viewport.zoom,
              top: (guide.from - viewport.y) * viewport.zoom,
              height: (guide.to - guide.from) * viewport.zoom,
            }}
          />
        ) : (
          <div
            key={`${guide.axis}-${guide.at}`}
            className="cv-snap-guide is-y"
            style={{
              top: (guide.at - viewport.y) * viewport.zoom,
              left: (guide.from - viewport.x) * viewport.zoom,
              width: (guide.to - guide.from) * viewport.zoom,
            }}
          />
        );
      })}
      {labelEdit !== null && (() => {
        const target = doc.elements.find((el) => el.id === labelEdit.id);
        if (target === undefined || !isConnector(target)) return null;
        return (
          <input
            className="cv-label-float"
            style={{ left: labelEdit.left, top: labelEdit.top }}
            placeholder="写点什么"
            aria-label="连线上的文字"
            ref={(node) => {
              if (node === null || document.activeElement === node) return;
              node.value = target.label;
              node.focus();
              node.select();
            }}
            onBlur={(event) => {
              setLabelEdit(null);
              if (cancelLabelEdit.current) {
                cancelLabelEdit.current = false;
                return;
              }
              commitText(target, event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                cancelLabelEdit.current = true;
                setLabelEdit(null);
              }
            }}
          />
        );
      })()}
      {handleStyle !== null && resizeTarget !== undefined && (
        <div className="cv-resize" style={handleStyle}>
          {RESIZE_HANDLES.map((handle) => (
            <span
              key={handle}
              className={`cv-handle cv-handle-${handle}`}
              onPointerDown={(event) => beginResize(event, handle, resizeTarget)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
