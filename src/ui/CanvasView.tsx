import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { connectorLabelPoint, connectorPath, type ConnectorRouting } from '../canvas/connector-path';
import { elementsInRect, normalizeRect } from '../canvas/marquee';
import { screenToWorld, zoomAt } from '../canvas/viewport';
import {
  endpointPoint,
  isConnector,
  type CanvasElement,
  type CanvasStoreApi,
  type ElementId,
  type GeometricElement,
} from '../types/canvas';
import { creationFor, specAt, type ToolMode } from './tool-mode';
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
}

interface DragState {
  id: ElementId;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  dx: number;
  dy: number;
}

interface PanState {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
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
 * 把指针捕获到这个节点上 —— 拖出边界之后事件还能回来。
 *
 * `setPointerCapture` 在指针已经不活跃时会抛 `NotFoundError`（手势被打断、
 * 或者事件是程序造出来的）。捕获失败顶多是拖出画布时收不到事件，
 * 不该让整个按下处理中断 —— 那一断用户会觉得「点了没反应」。
 */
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
export function CanvasView({
  store,
  mode,
  onPlaced,
  onQuickAdd,
  onConnectPick,
  connectFrom = null,
  onConnectCancel,
}: CanvasViewProps) {
  const { doc, selection } = useCanvasState(store);
  const viewport = doc.viewport;
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [pan, setPan] = useState<PanState | null>(null);
  const [marquee, setMarquee] = useState<MarqueeState | null>(null);
  const [editing, setEditing] = useState<ElementId | null>(null);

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
      // 触控板的捏合手势会带 ctrlKey，deltaY 很小，所以步长要放大一点。
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.002));
      store.setViewport(zoomAt(current, point, current.zoom * factor));
    };

    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [store]);

  const selected = new Set(selection);
  const lookup = (id: ElementId): CanvasElement | undefined => store.getElement(id);

  const connectors = doc.elements.filter(isConnector);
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

  function beginDrag(event: ReactPointerEvent<HTMLDivElement>, el: GeometricElement): void {
    if (editing === el.id) return;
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
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({
      id: el.id,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: el.x,
      originY: el.y,
      dx: 0,
      dy: 0,
    });
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag({
      ...drag,
      dx: (event.clientX - drag.startClientX) / viewport.zoom,
      dy: (event.clientY - drag.startClientY) / viewport.zoom,
    });
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    setDrag(null);

    // 取整，否则拖一下画布上就全是 137.4218753 这种坐标。
    const x = Math.round(drag.originX + drag.dx);
    const y = Math.round(drag.originY + drag.dy);
    // 一格都没动就别产生 patch —— 否则撤销栈里全是「什么都没发生」。
    if (x === drag.originX && y === drag.originY) return;
    store.updateElements([{ id: drag.id, patch: { x, y } }], 'user');
  }

  function beginPan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (editing !== null) return;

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

    capture(event.currentTarget, event.pointerId);
    setPan({
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
    });
  }

  function movePan(event: ReactPointerEvent<HTMLDivElement>): void {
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
      className={`cv-viewport is-mode-${mode}${pan ? ' is-panning' : ''}${marquee !== null ? ' is-marquee' : ''}`}
      ref={viewportRef}
      onPointerDown={beginPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
      onDoubleClick={handleDoubleClick}
    >
      <div className="cv-world" style={worldStyle}>
        <svg className="cv-connectors">
          {connectors.map((connector) => {
            const from = endpointPoint(connector.from, lookup);
            const to = endpointPoint(connector.to, lookup);
            const d = connectorPath(from, to, connector.routing as ConnectorRouting);
            const label = connectorLabelPoint(from, to, 12, connector.routing as ConnectorRouting);
            const active = selected.has(connector.id);
            return (
              <g key={connector.id}>
                <path
                  className="cv-connector-hit"
                  d={d}
                  onPointerDown={(event) => {
                    // 放置模式下不抢这一下：用户指的是「在这里放东西」，
                    // stopPropagation 会让容器收不到，点了没反应。
                    if (mode === 'select') selectElement(event, connector.id);
                  }}
                />
                <path
                  className={active ? 'cv-connector is-selected' : 'cv-connector'}
                  d={d}
                  markerEnd="url(#cv-arrow)"
                />
                {connector.label !== '' && (
                  // 标签是普通 <text> 放在线的侧方，不是 textPath。
                  // 排在线上的话文字会跟着线的方向躺倒，而且线正好从字中间穿过去。
                  <text
                    className="cv-connector-label"
                    x={label.x}
                    y={label.y}
                    textAnchor="middle"
                    dominantBaseline="middle"
                  >
                    {connector.label}
                  </text>
                )}
              </g>
            );
          })}
          <defs>
            <marker
              id="cv-arrow"
              markerWidth="9"
              markerHeight="9"
              refX="7"
              refY="4.5"
              orient="auto"
              markerUnits="userSpaceOnUse"
            >
              <path d="M 0 0 L 7 4.5 L 0 9 z" fill="#94a3b8" />
            </marker>
          </defs>
        </svg>

        {shapes.map((el) => {
          const active = selected.has(el.id);
          const offset = drag && drag.id === el.id ? drag : null;
          const className = [
            'cv-el',
            `cv-el-${el.type}`,
            el.type === 'shape' ? `cv-el-shape-${el.shape}` : '',
            active ? 'is-selected' : '',
            connectFrom === el.id ? 'is-connect-source' : '',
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
                left: el.x + (offset?.dx ?? 0),
                top: el.y + (offset?.dy ?? 0),
                width: el.width,
                height: el.height,
                zIndex: el.z,
                transform: el.rotation === 0 ? undefined : `rotate(${el.rotation}deg)`,
              }}
              onPointerDown={(event) => beginDrag(event, el)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onDoubleClick={(event) => {
                event.stopPropagation();
                setEditing(el.id);
              }}
            >
              {el.type === 'shape' && el.shape === 'diamond' && (
                // 菱形用 SVG 画，不用 CSS clip-path。
                // clip-path 会把边框一起裁掉 —— 160×80 的菱形四角被切掉后，
                // 2px 的边框只在四条边的中点残留几个像素，视觉上等于「没有框」。
                <svg
                  className="cv-diamond"
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  <polygon points="50,1 99,50 50,99 1,50" vectorEffect="non-scaling-stroke" />
                </svg>
              )}
              <div
                className="cv-el-text"
                contentEditable={editing === el.id}
                suppressContentEditableWarning
                ref={(node) => {
                  if (node && editing === el.id && document.activeElement !== node) node.focus();
                }}
                onBlur={(event) => {
                  if (editing !== el.id) return;
                  setEditing(null);
                  commitText(el, event.currentTarget.textContent ?? '');
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') event.currentTarget.blur();
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    event.currentTarget.blur();
                  }
                }}
              >
                {el.text}
              </div>
            </div>
          );
        })}
      </div>
      {/* 选框画在世界层【外面】，用屏幕像素 —— 画在世界层里的话，
          缩放 200% 时那圈 1px 的边会跟着变成 2px，看着像根粗管子。 */}
      {marqueeBox !== null && (marqueeBox.width > 0 || marqueeBox.height > 0) && (
        <div className="cv-marquee" style={marqueeScreenStyle} />
      )}
    </div>
  );
}
