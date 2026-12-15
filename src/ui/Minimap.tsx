import { useMemo, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import {
  MINIMAP_HEIGHT,
  MINIMAP_WIDTH,
  computeMinimap,
  minimapDragToViewport,
  minimapPointToViewport,
} from '../canvas/minimap';
import type { Size } from '../canvas/viewport';
import type { CanvasElement, ElementId, Viewport } from '../types/canvas';

interface MinimapProps {
  elements: readonly CanvasElement[];
  viewport: Viewport;
  canvasSize: Size;
  selectedIds: readonly ElementId[];
  onNavigate: (next: Viewport) => void;
  onClose: () => void;
}

/**
 * 画布右上角极简小地图（参考 VS Code 小地图）：
 * - 无冗余标题栏、低存在感半透明停靠，悬停时浮现极简关闭按钮；
 * - 点击任意区域瞬间居中跳转，按住视口框拖动可丝滑平移画布。
 */
export function Minimap({
  elements,
  viewport,
  canvasSize,
  selectedIds,
  onNavigate,
  onClose,
}: MinimapProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    mode: 'pan-box' | 'scrub';
    startClientX: number;
    startClientY: number;
    startViewport: Viewport;
    scale: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const layout = useMemo(
    () => computeMinimap(elements, viewport, canvasSize, selectedSet),
    [elements, viewport, canvasSize, selectedSet],
  );

  function localPoint(event: ReactPointerEvent<SVGSVGElement>): { x: number; y: number } {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect === undefined) return { x: 0, y: 0 };
    return {
      x: ((event.clientX - rect.left) / Math.max(1, rect.width)) * layout.width,
      y: ((event.clientY - rect.top) / Math.max(1, rect.height)) * layout.height,
    };
  }

  function onPointerDown(event: ReactPointerEvent<SVGSVGElement>): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const pt = localPoint(event);
    const vr = layout.viewportRect;
    const insideViewport =
      pt.x >= vr.x && pt.x <= vr.x + vr.width && pt.y >= vr.y && pt.y <= vr.y + vr.height;

    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }

    if (insideViewport) {
      dragRef.current = {
        pointerId: event.pointerId,
        mode: 'pan-box',
        startClientX: event.clientX,
        startClientY: event.clientY,
        startViewport: viewport,
        scale: layout.scale,
        offsetX: layout.offsetX,
        offsetY: layout.offsetY,
      };
      return;
    }

    // 点在视口框外：立即居中跳过去，并支持继续拖动浏览。
    const jumped = minimapPointToViewport(pt, layout, viewport.zoom, canvasSize);
    onNavigate(jumped);
    dragRef.current = {
      pointerId: event.pointerId,
      mode: 'scrub',
      startClientX: event.clientX,
      startClientY: event.clientY,
      startViewport: jumped,
      scale: layout.scale,
      offsetX: layout.offsetX,
      offsetY: layout.offsetY,
    };
  }

  function onPointerMove(event: ReactPointerEvent<SVGSVGElement>): void {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const rect = svgRef.current?.getBoundingClientRect();
    const ratioX = rect === undefined ? 1 : layout.width / Math.max(1, rect.width);
    const ratioY = rect === undefined ? 1 : layout.height / Math.max(1, rect.height);
    const dxMap = (event.clientX - drag.startClientX) * ratioX;
    const dyMap = (event.clientY - drag.startClientY) * ratioY;
    onNavigate(minimapDragToViewport(drag.startViewport, dxMap, dyMap, { scale: drag.scale }));
  }

  function onPointerUp(event: ReactPointerEvent<SVGSVGElement>): void {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
    }
  }

  return (
    <div className="canvas-minimap" role="region" aria-label="画布小地图">
      <button
        type="button"
        className="minimap-close"
        onClick={onClose}
        aria-label="收起小地图"
        title="收起小地图"
      >
        ×
      </button>
      <svg
        ref={svgRef}
        className="minimap-svg"
        width={MINIMAP_WIDTH}
        height={MINIMAP_HEIGHT}
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {layout.edges.map((edge) => (
          <line
            key={edge.id}
            x1={edge.x1}
            y1={edge.y1}
            x2={edge.x2}
            y2={edge.y2}
            className="minimap-edge"
          />
        ))}
        {layout.nodes.map((node) => (
          <rect
            key={node.id}
            x={node.x}
            y={node.y}
            width={node.width}
            height={node.height}
            rx={node.rx}
            fill={node.fill}
            stroke={node.selected ? '#4f46e5' : node.stroke}
            strokeWidth={node.selected ? 1.5 : 0.75}
            className={node.selected ? 'minimap-node is-selected' : 'minimap-node'}
          />
        ))}
        <rect
          className="minimap-viewport"
          x={layout.viewportRect.x}
          y={layout.viewportRect.y}
          width={layout.viewportRect.width}
          height={layout.viewportRect.height}
          rx={3}
        />
      </svg>
    </div>
  );
}
