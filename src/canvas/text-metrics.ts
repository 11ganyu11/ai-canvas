import type { Size } from './viewport';

/**
 * 估一段文字在给定宽度里要占多大，好把元素撑到装得下。
 *
 * 为什么需要它：模型（和人）画图时会写 `text: "收集数据"` 但把框填成 70 宽 ——
 * 16px 的四个汉字要 64 再加内边距，于是字从框里溢出来，或者被压成两行。
 * **不能靠 DOM 量**：这些计算发生在数据层（测试跑在 node，没有浏览器），
 * 而且要在写进 doc 之前就知道尺寸，否则存下来的和图对不上。
 *
 * 估的规则故意简单：汉字按 1 个字号宽，西文数字按 0.55 个字号宽。
 * 宁可估宽一点 —— 少一截字比多留一点白难受得多。
 */
export const TEXT_PADDING_X = 12;
export const TEXT_PADDING_Y = 10;
export const LINE_HEIGHT = 1.45;
export const MAX_AUTO_HEIGHT = 1200;

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/u;

/** 一个字符大约占几个字号的宽。 */
export function charWidth(ch: string, fontSize: number): number {
  return CJK.test(ch) ? fontSize : fontSize * 0.55;
}

function lineWidth(text: string, fontSize: number): number {
  let total = 0;
  for (const ch of text) total += charWidth(ch, fontSize);
  return total;
}

/** 按可用宽度把一段文字折成几行。空串算 0 行。 */
export function wrapLines(text: string, fontSize: number, available: number): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    if (paragraph.length === 0) {
      lines += 1;
      continue;
    }
    let used = 0;
    let count = 1;
    for (const ch of paragraph) {
      const w = charWidth(ch, fontSize);
      if (used + w > available && used > 0) {
        count += 1;
        used = w;
      } else {
        used += w;
      }
    }
    lines += count;
  }
  return lines;
}

/**
 * 算出装得下这段文字的尺寸。**只放大不缩小** —— 用户/模型显式给的尺寸
 * 再大也保留（那是排版意图），只有装不下才撑开。
 */
export function fitBoxToText(box: Size, text: string | undefined, fontSize?: number): Size {
  const content = (text ?? '').trim();
  if (content.length === 0) return box;
  const size = Number.isFinite(fontSize) && (fontSize ?? 0) > 0 ? (fontSize as number) : 16;

  // 宽度至少要容得下一个字符，否则折出来的行数是假的
  const minWidth = Math.ceil(charWidth('字', size)) + TEXT_PADDING_X * 2;
  let width = box.width;
  let height = box.height;
  if (width < minWidth) width = minWidth;

  const available = Math.max(1, width - TEXT_PADDING_X * 2);
  const lines = wrapLines(content, size, available);
  const needed = Math.ceil(lines * size * LINE_HEIGHT + TEXT_PADDING_Y * 2);
  if (needed > height) height = Math.min(MAX_AUTO_HEIGHT, Math.max(needed, height));

  if (width === box.width && height === box.height) return box;
  return { width, height };
}

/** 折行后最长那一行有多宽 —— 提示词/校验里判断「会不会溢出」用。 */
export function widestLine(text: string, fontSize = 16): number {
  return Math.max(0, ...text.split('\n').map((line) => lineWidth(line, fontSize)));
}