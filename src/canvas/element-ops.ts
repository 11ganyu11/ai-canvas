import {
  isConnector,
  type CanvasElement,
  type CreateElementSpec,
  type ElementId,
  type EndpointSpec,
  type UpdateElementSpec,
} from '../types/canvas';

/**
 * 右键菜单里那两件「要算一下」的事：复制一份、改层级。
 *
 * 都是纯函数 —— 输入元素，输出「交给 store 的东西」，不碰 DOM 也不碰 store。
 * 理由和 `placement.ts` / `resize.ts` 一样：这里能出的错（少带一个字段、
 * 复制出一条指向空气的连线、点了没变化却还是写一条记录）每条都值得测，
 * 而它们在组件里是测不到的。
 */

/** 复制出来的那一份往右下挪多少。和 `PLACEMENT_STEP` 是同一个量级。 */
export const DUPLICATE_OFFSET = 24;

function toSpec(endpoint: { kind: 'element'; elementId: ElementId; anchor?: string } | { kind: 'point'; x: number; y: number }): EndpointSpec {
  if (endpoint.kind === 'point') return { x: endpoint.x, y: endpoint.y };
  return endpoint.anchor === undefined
    ? { id: endpoint.elementId }
    : { id: endpoint.elementId, anchor: endpoint.anchor as NonNullable<Extract<EndpointSpec, { id: ElementId }>['anchor']> };
}

/**
 * 把已有元素翻成创建用的 spec。
 *
 * **产物里没有 id，也没有 ref** —— 冻结约定第 2 条：最终 id 只能由 store 生成。
 * 自己编一个塞进去，第二次复制就会和上一次撞车。
 */
export function duplicateSpecs(
  elements: readonly CanvasElement[],
  offset: number = DUPLICATE_OFFSET,
): CreateElementSpec[] {
  return elements.map((el) => {
    if (isConnector(el)) {
      // 端点照旧指着原来那两个元素：复制一条线，得到的是「同样两个节点之间的
      // 另一条线」，而不是一条指向某个不存在的东西的线。
      return {
        type: 'connector',
        from: toSpec(el.from),
        to: toSpec(el.to),
        routing: el.routing,
        label: el.label,
        style: { ...el.style },
      };
    }

    const spec: CreateElementSpec = {
      type: el.type,
      x: el.x + offset,
      y: el.y + offset,
      width: el.width,
      height: el.height,
      rotation: el.rotation,
      text: el.text,
      style: { ...el.style },
    };
    if (el.type === 'shape') spec.shape = el.shape;
    if (el.type === 'text') spec.autoSize = el.autoSize;
    if (el.linkProjectId !== undefined) spec.linkProjectId = el.linkProjectId;
    return spec;
  });
}

/**
 * 把选中的元素挪到最上层 / 最下层。
 *
 * **只返回真的变了的那些。** 点了菜单但顺序其实没变时返回空数组 ——
 * 每点一次就写一条「移动了 1 个元素」的空记录，撤销栈很快被这种记录灌满，
 * 用户点五次撤销都退不回他真正想退的那一步。
 *
 * 也**只返回选中的那些**：没选中的元素层级不该被顺手改掉。
 */
export function reorderZ(
  elements: readonly CanvasElement[],
  moving: readonly ElementId[],
  to: 'front' | 'back',
): Array<{ id: ElementId; z: number }> {
  if (moving.length === 0) return [];
  const movingSet = new Set(moving);

  const byZ = (a: CanvasElement, b: CanvasElement): number => a.z - b.z || a.id.localeCompare(b.id);
  const move = elements.filter((el) => movingSet.has(el.id)).sort(byZ);
  if (move.length === 0) return [];

  const stay = elements.filter((el) => !movingSet.has(el.id));
  // 全都在动 = 它们之间的相对顺序没有变化可言。
  if (stay.length === 0) return [];

  if (to === 'front') {
    const stayMax = Math.max(...stay.map((el) => el.z));
    if (move.every((el) => el.z > stayMax)) return [];
    const base = Math.max(...elements.map((el) => el.z)) + 1;
    return move.map((el, index) => ({ id: el.id, z: base + index }));
  }

  const stayMin = Math.min(...stay.map((el) => el.z));
  if (move.every((el) => el.z < stayMin)) return [];
  const base = Math.min(...elements.map((el) => el.z)) - move.length;
  return move.map((el, index) => ({ id: el.id, z: base + index }));
}

/** 把 `reorderZ` 的结果变成 `updateElements` 收的格式。只是让调用点短一点。 */
export function zSpecs(changes: readonly { id: ElementId; z: number }[]): UpdateElementSpec[] {
  return changes.map((change) => ({ id: change.id, patch: { z: change.z } }));
}
