/**
 * 固定坐标端点该挂在哪个框上。
 *
 * ==========================================================================
 * 为什么需要这个文件
 * ==========================================================================
 * 连线的端点有两种：挂在元素上（`{kind:'element'}`），或者写死一个坐标
 * （`{kind:'point'}`）。后者是「没有主人的点」—— 框挪走了，线不跟。
 *
 * AI 生成的连线一般挂在元素上，但用户手动连线、或者老文档里，很常见的
 * 是固定坐标。于是同一个动作（拖框）出现两种结果：挂在元素上的线跟着走，
 * 固定坐标的线留在原地、从框里斜着穿出去。
 *
 * 这里只回答一个问题：**这个点是不是贴在某个框的某条边上**。是的话，
 * 它在语义上就属于那个框，拖动时跟着走、松手时改写成挂在元素上。
 *
 * ==========================================================================
 * 判据
 * ==========================================================================
 * ① 到这个框的四条边里最近的一条，距离不超过 `ATTACH_TOLERANCE`；
 * ② 而且要落在那条边的**跨度之内**（外扩同样一个容差）——
 *    一个点在框的左上角外面 6px，它对「上边」和「左边」一样近，
 *    但它在两条边的延长线上都算贴边，随便挑一条会挑错。
 */

import type { AnchorSide } from '../types/canvas';

export interface AttachBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AttachPoint {
  x: number;
  y: number;
}

/** 多近才算「贴在这条边上」。单位是世界坐标（缩放无关）。 */
export const ATTACH_TOLERANCE = 10;

/** 一个点贴在哪个框的哪条边上，以及在这条边上的位置（0 到 1）。 */
export interface Attachment {
  side: Exclude<AnchorSide, 'auto'>;
  /** 沿这条边的位置：左右两条边按 y，上下两条边按 x。 */
  t: number;
  /** 到这个框的距离（世界坐标），用来在多个框里挑最近的那个。 */
  distance: number;
}

const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);

/**
 * 这个点是不是贴着 `box` 的某条边。
 *
 * 贴着就返回挂在哪条边、边上哪个位置；不贴返回 `null`。
 * 多个框都贴着时，调用方用 `distance` 挑最近的那个。
 */
export function edgeAttachment(point: AttachPoint, box: AttachBox): Attachment | null {
  const left = box.x;
  const right = box.x + box.width;
  const top = box.y;
  const bottom = box.y + box.height;
  const span = box.height;
  const wide = box.width;

  const candidates: Array<{ side: Attachment['side']; distance: number; t: number }> = [];
  // 只有当点落在边的跨度之内（含容差）时，才算贴着那条边。
  const inY = point.y >= top - ATTACH_TOLERANCE && point.y <= bottom + ATTACH_TOLERANCE;
  const inX = point.x >= left - ATTACH_TOLERANCE && point.x <= right + ATTACH_TOLERANCE;

  if (inY) {
    candidates.push({ side: 'left', distance: Math.abs(point.x - left), t: span === 0 ? 0 : clamp01((point.y - top) / span) });
    candidates.push({ side: 'right', distance: Math.abs(point.x - right), t: span === 0 ? 0 : clamp01((point.y - top) / span) });
  }
  if (inX) {
    candidates.push({ side: 'top', distance: Math.abs(point.y - top), t: wide === 0 ? 0 : clamp01((point.x - left) / wide) });
    candidates.push({ side: 'bottom', distance: Math.abs(point.y - bottom), t: wide === 0 ? 0 : clamp01((point.x - left) / wide) });
  }

  let best: (typeof candidates)[number] | null = null;
  for (const item of candidates) {
    if (item.distance > ATTACH_TOLERANCE) continue;
    if (best === null || item.distance < best.distance) best = item;
  }
  return best === null ? null : { side: best.side, t: best.t, distance: best.distance };
}

/** 反方向：这条边上、这个位置的点在哪。 */
export function pointOnEdge(side: Attachment['side'], box: AttachBox, t: number): AttachPoint {
  const at = clamp01(t);
  switch (side) {
    case 'left':
      return { x: box.x, y: box.y + box.height * at };
    case 'right':
      return { x: box.x + box.width, y: box.y + box.height * at };
    case 'top':
      return { x: box.x + box.width * at, y: box.y };
    default:
      return { x: box.x + box.width * at, y: box.y + box.height };
  }
}

/**
 * 框从 `start` 挪到 `moved` 之后，这个固定坐标端点应该在哪。
 *
 * 原本不在这个框边上的点原样返回 `null` —— 它属于别人，别乱动。
 */
export function followPoint(
  point: AttachPoint,
  start: AttachBox,
  moved: AttachBox,
): { side: Attachment['side']; point: AttachPoint } | null {
  const attachment = edgeAttachment(point, start);
  if (attachment === null) return null;
  return { side: attachment.side, point: pointOnEdge(attachment.side, moved, attachment.t) };
}