import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { connectorLabelPoint, connectorPath, type ConnectorRouting } from '../canvas/connector-path';
import { zoomAt } from '../canvas/viewport';
import {
  endpointPoint,
  isConnector,
  type CanvasElement,
  type CanvasStoreApi,
  type ElementId,
  type GeometricElement,
} from '../types/canvas';
import { useCanvasState } from './useCanvasState';

interface CanvasViewProps {
  store: CanvasStoreApi;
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

/**
 * 画布渲染层。
 *
 * 两条规矩（docs/CONTRACT.md §2-①）：
 *   1. 元素坐标全是【世界坐标】，屏幕换算只发生在这个文件里（世界层一个 transform 搞定）。
 *   2. 拖动时【不写 store】。每一像素写一次会把撤销栈灌满「移动了 1 像素」，
 *      用户按一次撤销只退回一格就再也退不回去了。所以拖动期间只改本地 state，
 *      松手时才落一次 updateElements —— 一次拖动 = 一条撤销记录。
 */
export function CanvasView({ store }: CanvasViewProps) {
  const { doc, selection } = useCanvasState(store);
  const viewport = doc.viewport;
  const viewportRef = useRef<HTMLDivElement | null>(null);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [pan, setPan] = useState<PanState | null>(null);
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

  function commitText(el: CanvasElement, raw: string): void {
    const text = raw.replace(/\s+$/, '');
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
    event.currentTarget.setPointerCapture(event.pointerId);
    store.setSelection([]);
    setPan({
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: viewport.x,
      originY: viewport.y,
    });
  }

  function movePan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!pan || pan.pointerId !== event.pointerId) return;
    const zoom = viewport.zoom;
    store.setViewport({
      x: pan.originX - (event.clientX - pan.startClientX) / zoom,
      y: pan.originY - (event.clientY - pan.startClientY) / zoom,
      zoom,
    });
  }

  function endPan(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!pan || pan.pointerId !== event.pointerId) return;
    setPan(null);
  }

  const worldStyle: CSSProperties = {
    transform: `translate(${-viewport.x * viewport.zoom}px, ${-viewport.y * viewport.zoom}px) scale(${viewport.zoom})`,
  };

  return (
    <div
      className={`cv-viewport${pan ? ' is-panning' : ''}`}
      ref={viewportRef}
      onPointerDown={beginPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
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
                  onPointerDown={(event) => selectElement(event, connector.id)}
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
    </div>
  );
}
