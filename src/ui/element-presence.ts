import type { ElementId } from '../types/canvas';

/**
 * 「手上这个东西还在画布上吗」。
 *
 * 用在两条状态清理上：正在编辑的元素被别处删掉、正在改大小的元素被别处删掉。
 * 不清理的表现很怪 —— 编辑框还开着、点哪儿都没反应；或者松手时对一个已经
 * 不存在的元素写 patch，直接抛 ELEMENT_NOT_FOUND。
 *
 * 抽出来是因为 CanvasView 里这两条 effect 没有测试环境可跑（项目不带 jsdom）。
 */
export function targetGone(
  id: ElementId | null | undefined,
  exists: (id: ElementId) => boolean,
): boolean {
  if (id === null || id === undefined) return false;
  return !exists(id);
}
