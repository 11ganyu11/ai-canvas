import type { Bounds } from '../types/canvas';

/**
 * 文本装不下时把框放高。
 *
 * 只有这一个纯函数 —— 真正的测量（文字在给定宽度下要多高）必须问浏览器，
 * 那部分在 CanvasView 里。这里只做「量出来的数字怎么变成新盒子」这个决定，
 * 而决定才是容易写错的地方：缩不缩、取不取整、有没有上限。
 *
 * 规矩是**只长不缩**。文字变短时把框收回去看着很聪明，实际用起来很烦：
 * 用户把框拉高留白、或者在别处改了一个字，整个盒子就跳一下。
 */

/**
 * 浏览器量出来的高度换算回世界坐标。
 *
 * 画布是 `transform: scale(zoom)` 缩放出来的，`getBoundingClientRect()`
 * 给的是**屏幕像素**：800% 下量出 320px，直接写进 height 就等于把缩放
 * 乘进了世界坐标（40 → 320），下次再量又乘一遍 —— 越缩放框越长，
 * 而且每次缩放都写一条 system patch，撤销栈也跟着脏。
 *
 * padding 不用除：`getComputedStyle` 给的是未缩放的布局值。
 */
export function worldContentHeight(screenHeight: number, zoom: number, padding = 0): number {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const measured = Number.isFinite(screenHeight) ? Math.max(0, screenHeight) : 0;
  const extra = Number.isFinite(padding) ? Math.max(0, padding) : 0;
  return Math.ceil(measured / scale + extra);
}

/** 自动长高的上限。一段疯长的文字不该把画布撑到看不见别的元素。 */
export const MAX_TEXT_HEIGHT = 4000;

export function fitTextBox(box: Bounds, contentHeight: number, maxHeight = MAX_TEXT_HEIGHT): Bounds {
  const needed = Math.ceil(contentHeight);
  if (needed <= box.height) return box;
  return { ...box, height: Math.min(needed, maxHeight) };
}
