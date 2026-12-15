import {
  getElementBounds,
  isConnector,
  isGeometric,
  unionBounds,
  type Bounds,
  type CanvasElement,
  type ConnectorEndpoint,
  type CreateElementSpec,
  type ElementId,
  type EndpointSpec,
  type GeometricElement,
  type Viewport,
} from '../types/canvas';
import { visibleWorldRect, type Size } from './viewport';

/**
 * 画布元素剪贴板（支持 Ctrl+C / Ctrl+X / Ctrl+V，支持跨画布项目粘贴）。
 *
 * 核心体验保障：
 * 1. 节点与它们之间的内部连线一起复制时，粘贴会自动用批内 `ref` 重新接上新副本，
 *    而不是错连回旧节点或跨项目断链；
 * 2. 同画布连续粘贴时按 `PASTE_STEP` 阶梯错开，不叠死在原位；
 * 3. 跨画布粘贴或原位置已移出当前视口时，自动居中贴到当前可视区中央。
 */

export const CLIPBOARD_STORAGE_KEY = 'ai-canvas.clipboard.v1';
export const PASTE_STEP = 24;

export interface ClipboardPayload {
  version: 1;
  sourceProjectId: string;
  /** 本次复制时整组元素的世界坐标包围盒（用于跨画布/离屏居中换算）。 */
  bounds: Bounds | null;
  elements: CanvasElement[];
}

function clone<T>(value: T): T {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * 把选中的元素打包成剪贴板载荷。
 * 同时自动带出「两端都在选中几何节点集合内」的连线，避免框选一组流程图时漏掉线。
 */
export function buildClipboardPayload(
  selected: readonly CanvasElement[],
  allElements: readonly CanvasElement[],
  sourceProjectId: string,
): ClipboardPayload | null {
  if (selected.length === 0) return null;

  const selectedIds = new Set<ElementId>(selected.map((el) => el.id));
  const geomIds = new Set<ElementId>(selected.filter(isGeometric).map((el) => el.id));

  const picked: CanvasElement[] = selected.map((el) => clone(el));
  // 补齐选中节点之间的内部连线（如果用户只点了几个框没点到线，顺手把框之间的线也带上）。
  for (const el of allElements) {
    if (!isConnector(el) || selectedIds.has(el.id)) continue;
    if (
      el.from.kind === 'element' &&
      el.to.kind === 'element' &&
      geomIds.has(el.from.elementId) &&
      geomIds.has(el.to.elementId)
    ) {
      picked.push(clone(el));
      selectedIds.add(el.id);
    }
  }

  const byId = new Map(allElements.map((el) => [el.id, el]));
  const bounds = unionBounds(picked, (id) => byId.get(id));

  return {
    version: 1,
    sourceProjectId,
    bounds,
    elements: picked,
  };
}

export function saveClipboardPayload(
  payload: ClipboardPayload,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const area = storage ?? globalThis.localStorage;
    area.setItem(CLIPBOARD_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    /* 隐私模式或配额满时忽略，内存副本仍可继续粘贴 */
  }
}

export function loadClipboardPayload(
  storage?: Pick<Storage, 'getItem'>,
): ClipboardPayload | null {
  try {
    const area = storage ?? globalThis.localStorage;
    const raw = area.getItem(CLIPBOARD_STORAGE_KEY);
    if (raw === null || raw === '') return null;
    const parsed = JSON.parse(raw) as Partial<ClipboardPayload> | null;
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      typeof parsed.sourceProjectId !== 'string' ||
      !Array.isArray(parsed.elements) ||
      parsed.elements.length === 0
    ) {
      return null;
    }
    return parsed as ClipboardPayload;
  } catch {
    return null;
  }
}

export interface PasteContext {
  targetProjectId: string;
  viewport: Viewport;
  canvasSize: Size;
  /** 本次载荷在目标画布上的第几次连续粘贴（1 起算）。 */
  pasteIndex: number;
  /** 目标画布当前存在的元素 ID 集合（用于判断单选连线端点是否仍在目标画布）。 */
  existingIds: ReadonlySet<ElementId>;
}

function isBoxVisible(box: Bounds, view: Bounds): boolean {
  return (
    box.x + box.width > view.x &&
    box.x < view.x + view.width &&
    box.y + box.height > view.y &&
    box.y < view.y + view.height
  );
}

/**
 * 将剪贴板载荷转换为可直接交给 `store.createElements()` 的 spec 列表。
 *
 * - 同画布且原位仍在视野内：按 `pasteIndex * PASTE_STEP` 阶梯错开；
 * - 跨画布或原位已离开当前视野：以视口中心为基准，再按 `(pasteIndex - 1) * PASTE_STEP` 错开；
 * - 连线端点：优先指向同批新副本 `ref`；跨画布时不再指向已不存在的旧元素 ID，安全跳过断链。
 */
export function buildPasteSpecs(
  payload: ClipboardPayload,
  ctx: PasteContext,
): CreateElementSpec[] {
  const sameProject = payload.sourceProjectId === ctx.targetProjectId;
  const view = visibleWorldRect(ctx.viewport, ctx.canvasSize);
  const step = Math.max(1, ctx.pasteIndex);

  let dx = step * PASTE_STEP;
  let dy = step * PASTE_STEP;

  const box = payload.bounds;
  if (box !== null) {
    const keepOrigin = sameProject && isBoxVisible(box, view);
    if (!keepOrigin) {
      const targetCenterX = view.x + view.width / 2;
      const targetCenterY = view.y + view.height / 2;
      const boxCenterX = box.x + box.width / 2;
      const boxCenterY = box.y + box.height / 2;
      const repeatShift = (step - 1) * PASTE_STEP;
      dx = Math.round(targetCenterX - boxCenterX + repeatShift);
      dy = Math.round(targetCenterY - boxCenterY + repeatShift);
    }
  }

  const geoms: GeometricElement[] = payload.elements.filter(isGeometric);
  const refByOldId = new Map<ElementId, string>();
  const specs: CreateElementSpec[] = [];

  geoms.forEach((el, idx) => {
    const ref = `clip_${idx + 1}`;
    refByOldId.set(el.id, ref);
    const spec: CreateElementSpec = {
      ref,
      type: el.type,
      x: Math.round(el.x + dx),
      y: Math.round(el.y + dy),
      width: el.width,
      height: el.height,
      rotation: el.rotation,
      text: el.text,
      style: { ...el.style },
    };
    if (el.type === 'shape') spec.shape = el.shape;
    if (el.type === 'text' && el.autoSize !== undefined) spec.autoSize = el.autoSize;
    if (el.linkProjectId !== undefined) spec.linkProjectId = el.linkProjectId;
    specs.push(spec);
  });

  const resolveEndpoint = (ep: ConnectorEndpoint): EndpointSpec | null => {
    if (ep.kind === 'point') {
      return { x: Math.round(ep.x + dx), y: Math.round(ep.y + dy) };
    }
    const mappedRef = refByOldId.get(ep.elementId);
    if (mappedRef !== undefined) {
      return ep.anchor === 'auto' ? { ref: mappedRef } : { ref: mappedRef, anchor: ep.anchor };
    }
    if (sameProject && ctx.existingIds.has(ep.elementId)) {
      return ep.anchor === 'auto'
        ? { id: ep.elementId }
        : { id: ep.elementId, anchor: ep.anchor };
    }
    return null;
  };

  for (const el of payload.elements) {
    if (!isConnector(el)) continue;
    const from = resolveEndpoint(el.from);
    const to = resolveEndpoint(el.to);
    if (from === null || to === null) continue;
    specs.push({
      type: 'connector',
      from,
      to,
      routing: el.routing,
      label: el.label,
      style: { ...el.style },
    });
  }

  return specs;
}

/** 用于测试或展示时估算当前选中元素的包围盒。 */
export function boundsOfSelection(
  elements: readonly CanvasElement[],
  allElements: readonly CanvasElement[],
): Bounds | null {
  const byId = new Map(allElements.map((el) => [el.id, el]));
  if (elements.length === 0) return null;
  return unionBounds(elements, (id) => {
    const found = byId.get(id);
    return found === undefined ? undefined : found;
  });
}

export { getElementBounds };
