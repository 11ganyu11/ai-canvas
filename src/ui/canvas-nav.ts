import { ancestorIdsOf, uniqueProjectName, type ProjectMeta } from '../canvas/projects';
import type { ElementId } from '../types/canvas';

/**
 * 画布下钻导航栈：记录「从哪张画布的哪个节点跳进来的」。
 *
 * 只存 projectId 与可选的源节点 elementId，项目名称在展示时实时从最新项目列表解析，
 * 这样即便途中重命名了上级项目，面包屑也会立刻同步更新、永不陈旧。
 */

export interface NavCrumb {
  projectId: string;
  /** 离开上级画布时点击的源节点 ID，点面包屑返回后自动高亮定位它。 */
  elementId?: ElementId;
}

export const MAX_NAV_DEPTH = 12;

/**
 * 从 `fromProjectId` 的 `sourceElementId` 下钻到 `targetProjectId` 时更新导航栈。
 * - 若目标画布本来就在祖先链里（环形链接 A → B → A），截断到该层之前，防止无限叠栈；
 * - 否则压入当前层，超出最大深度时裁掉最老一层。
 */
export function pushNavCrumb(
  trail: readonly NavCrumb[],
  fromProjectId: string,
  targetProjectId: string,
  sourceElementId?: ElementId,
): NavCrumb[] {
  if (fromProjectId === targetProjectId) return [...trail];
  const existingIdx = trail.findIndex((item) => item.projectId === targetProjectId);
  if (existingIdx !== -1) {
    return trail.slice(0, existingIdx);
  }
  const crumb: NavCrumb =
    sourceElementId === undefined
      ? { projectId: fromProjectId }
      : { projectId: fromProjectId, elementId: sourceElementId };
  const next = [...trail, crumb];
  return next.length > MAX_NAV_DEPTH ? next.slice(next.length - MAX_NAV_DEPTH) : next;
}

/** 点击面包屑第 `index` 项时，取出目标层并截断其后的路径。 */
export function popNavTo(
  trail: readonly NavCrumb[],
  index: number,
): { target: NavCrumb; nextTrail: NavCrumb[] } | null {
  if (index < 0 || index >= trail.length) return null;
  const target = trail[index]!;
  return { target, nextTrail: trail.slice(0, index) };
}

/** 项目被删除后剔除失效的祖先层。 */
export function pruneNavTrail(
  trail: readonly NavCrumb[],
  validProjectIds: ReadonlySet<string>,
): NavCrumb[] {
  return trail.filter((item) => validProjectIds.has(item.projectId));
}

const DEFAULT_SUB_CANVAS_NAME = '未命名子画布';
const MAX_SUB_NAME_LEN = 24;

/**
 * 从节点文字派生一个干净且不重名的子画布名称。
 * 取第一行非空文本，压缩空白并截断到 24 字；空节点或占位文字自动兜底。
 */
export function deriveSubCanvasName(
  nodeText: string,
  existingNames: readonly string[],
): string {
  const firstLine = nodeText
    .split(/\r?\n/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .find((line) => line !== '');
  const base =
    firstLine === undefined || firstLine === ''
      ? DEFAULT_SUB_CANVAS_NAME
      : firstLine.slice(0, MAX_SUB_NAME_LEN);
  return uniqueProjectName(existingNames, base);
}

/**
 * 按项目的 `parentId` 链生成从根到父级的面包屑路径。
 * 这样即便用户直接从左侧项目树点击某个子画布，左上角依然能显示上级返回面包屑。
 */
export function trailFromParentChain(
  projects: readonly ProjectMeta[],
  projectId: string,
): NavCrumb[] {
  return ancestorIdsOf(projects, projectId)
    .reverse()
    .map((id) => ({ projectId: id }));
}
