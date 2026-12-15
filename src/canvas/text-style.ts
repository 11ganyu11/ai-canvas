import type { CanvasElement, ElementId, ElementStyle, UpdateElementSpec } from '../types/canvas';

/**
 * 文字样式：字号、颜色、粗细。
 *
 * 数据侧的字段 `ElementStyle` 早就有（`color` / `fontSize` / `fontWeight` / `textAlign`），
 * 这里补的是**给它调值的规矩** —— 界面上按一下「+」到底加多少、加到头是多少、
 * 存进去的值万一坏了按什么算。这些是纯计算，值得单测；画在屏幕上的事交给渲染层。
 */

export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 72;
export const FONT_STEP = 2;
export const DEFAULT_FONT_SIZE = 16;

/** 界面上的常用字号，第一档是正文。 */
export const FONT_PRESETS: readonly number[] = [12, 14, 16, 20, 24, 32, 48];

/** 10 种常用文字颜色：第一档固定正文黑（兼容默认回落），新增纯白适配深色卡片及冷灰/深蓝/深棕。 */
export const TEXT_COLORS: readonly string[] = [
  '#0b1220',
  '#ffffff',
  '#475569',
  '#1e3a5f',
  '#2563eb',
  '#4f46e5',
  '#059669',
  '#d97706',
  '#dc2626',
  '#7c3aed',
];

export interface TextStyleValues {
  color: string;
  fontSize: number;
  fontWeight: 'normal' | 'bold';
  textAlign: 'left' | 'center' | 'right';
}

/** 夹到 [MIN, MAX] 并取整。NaN / Infinity 一律按默认字号算 —— 坏数据不该让文字消失。 */
export function clampFontSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_FONT_SIZE;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

/** 按一下 +/-。到头了就停在头，不会绕回去。 */
export function stepFontSize(current: number | undefined, direction: -1 | 1): number {
  return clampFontSize(clampFontSize(current) + direction * FONT_STEP);
}

/**
 * 这个元素身上有文字可调吗？
 * 三种有：文本、便签、图形（后两种的文字也是显示的）。连线上的 `label` 不算 ——
 * 它是贴着线画的一小段，字号由线的粗细决定，用户没法单独调它。
 */
export function supportsTextStyle(el: CanvasElement): boolean {
  return el.type === 'text' || el.type === 'note' || el.type === 'shape';
}

/** 把元素上（可能残缺的）样式读成四个确定的值。 */
export function textStyleOf(style: ElementStyle | undefined): TextStyleValues {
  return {
    color: style?.color ?? TEXT_COLORS[0]!,
    fontSize: clampFontSize(style?.fontSize),
    fontWeight: style?.fontWeight === 'bold' ? 'bold' : 'normal',
    textAlign: style?.textAlign ?? 'center',
  };
}

/**
 * 一次给一批元素套同一套文字样式。
 *
 * ⚠️ `style` 在 store 里是**整块替换**，不是逐字段合并 —— 所以这里必须先把
 * 元素自己原来的样式铺开再盖上去。否则「调大字号」之后点一下「加粗」，
 * 字号就被抹回默认值了（这个 bug 真的发生过）。
 */
export function styleUpdates(
  elements: readonly { id: ElementId; style?: ElementStyle }[],
  style: ElementStyle,
): UpdateElementSpec[] {
  return elements.map((el) => ({ id: el.id, patch: { style: { ...el.style, ...style } } }));
}