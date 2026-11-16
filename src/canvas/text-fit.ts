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

/** 自动长高的上限。一段疯长的文字不该把画布撑到看不见别的元素。 */
export const MAX_TEXT_HEIGHT = 4000;

export function fitTextBox(box: Bounds, contentHeight: number, maxHeight = MAX_TEXT_HEIGHT): Bounds {
  const needed = Math.ceil(contentHeight);
  if (needed <= box.height) return box;
  return { ...box, height: Math.min(needed, maxHeight) };
}
