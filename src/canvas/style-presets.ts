import type { CanvasElement, ElementStyle } from '../types/canvas';

/**
 * 样式预设：把「好看」变成可以一键套用的东西。
 *
 * 为什么需要：`ElementStyle` 里的字段（`fill` / `stroke` / `fontSize` / `cornerRadius`…）
 * 早就有，但用户要自己一项项凑出「大标题 + 淡蓝面板 + 白卡片」这种版式，
 * 得调十几次。预设 = 一组**配合协调**的值，点一下整套生效。
 *
 * 这一层只算值，不碰 DOM：`style` 是**部分**样式（只写预设关心的字段），
 * 套用时要和元素原有样式合并（`ElementPatch.style` 是整块替换，见 CONTRACT v2.18）。
 */

export type StylePresetId =
  | 'panel'
  | 'card'
  | 'title'
  | 'heading'
  | 'subtitle'
  | 'body'
  | 'arrow-strong';

export type PresetKind = CanvasElement['type'];

export interface StylePreset {
  id: StylePresetId;
  label: string;
  /** 悬停提示：这组值是干什么用的。 */
  hint: string;
  /** 只写预设关心的字段，合并时不会把别的字段抹成默认值。 */
  style: ElementStyle;
  /** 能用在哪些元素上。连线只有那一条「强调箭头」。 */
  kinds: readonly PresetKind[];
}

/**
 * 标题色用深蓝而不是纯黑：整张图的主色是蓝，标题跟着走才像一套。
 * `#1e40af` 在白底上对比度 8.6:1，够。
 */
export const PRESET_TITLE_COLOR = '#1e40af';
export const PRESET_INK = '#1e293b';
export const PRESET_MUTED = '#64748b';
export const PRESET_LINE = '#dbe3ef';
export const PRESET_PANEL_FILL = '#eff6ff';
export const PRESET_BLUE = '#2563eb';

export const STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'panel',
    label: '面板',
    hint: '淡蓝底、圆角、浅描边 —— 用来把一组东西框在一起（分层图的那一层）',
    style: { fill: PRESET_PANEL_FILL, stroke: PRESET_LINE, strokeWidth: 1, cornerRadius: 16 },
    kinds: ['shape'],
  },
  {
    id: 'card',
    label: '卡片',
    hint: '白底、细描边、小圆角 —— 装一个页面或一个步骤',
    style: { fill: '#ffffff', stroke: '#e2e8f0', strokeWidth: 1, cornerRadius: 10 },
    kinds: ['shape', 'note'],
  },
  {
    id: 'title',
    label: '大标题',
    hint: '40px 加粗深蓝 —— 整张图的名字，一张只用一个',
    style: { fontSize: 40, fontWeight: 'bold', color: PRESET_TITLE_COLOR },
    kinds: ['text', 'shape'],
  },
  {
    id: 'heading',
    label: '小标题',
    hint: '20px 加粗 —— 卡片里的名字、层名',
    style: { fontSize: 20, fontWeight: 'bold', color: PRESET_INK },
    kinds: ['text', 'shape', 'note'],
  },
  {
    id: 'subtitle',
    label: '副标题',
    hint: '15px 灰蓝 —— 大标题下面那句说明',
    style: { fontSize: 15, fontWeight: 'normal', color: PRESET_MUTED },
    kinds: ['text', 'shape'],
  },
  {
    id: 'body',
    label: '正文',
    hint: '13px 深灰 —— 卡片里那几行小字',
    style: { fontSize: 13, fontWeight: 'normal', color: '#475569' },
    kinds: ['text', 'shape', 'note'],
  },
  {
    id: 'arrow-strong',
    label: '粗箭头',
    hint: '3px 蓝色 —— 层与层之间的主流程，比普通连线重一档',
    style: { stroke: PRESET_BLUE, strokeWidth: 3 },
    kinds: ['connector'],
  },
];

export function presetById(id: StylePresetId): StylePreset | undefined {
  return STYLE_PRESETS.find((preset) => preset.id === id);
}

/** 当前选中的元素能用哪几个预设。空数组 = 这个元素类型一个也不适合。 */
export function presetsFor(kind: PresetKind): StylePreset[] {
  return STYLE_PRESETS.filter((preset) => preset.kinds.includes(kind));
}

/**
 * 一组元素**共用**的预设：只有**所有**元素都支持的预设才列出来。
 *
 * 为什么取交集而不是并集：多选时列出一个「只对其中两个生效」的按钮，
 * 点了之后另外三个不动，用户会以为功能坏了。
 */
export function presetsForAll(kinds: readonly PresetKind[]): StylePreset[] {
  if (kinds.length === 0) return [];
  return STYLE_PRESETS.filter((preset) => kinds.every((kind) => preset.kinds.includes(kind)));
}

/**
 * 填充底色色盘（16 色）：第一档保留透明（null），涵盖浅雾、莫兰迪低饱和、马卡龙柔和与深色强调主题，
 * 让用户直接在画布内配出和「整理美化」同级别的高级卡片。
 */
export const FILL_SWATCHES: readonly { label: string; value: string | null }[] = [
  { label: '透明', value: null },
  { label: '纯白', value: '#ffffff' },
  { label: '浅雾灰', value: '#f1f5f9' },
  { label: '雾霾蓝', value: '#f1f5fb' },
  { label: '天空浅蓝', value: PRESET_PANEL_FILL },
  { label: '青灰绿', value: '#f1f7f5' },
  { label: '薄荷浅绿', value: '#ecfdf5' },
  { label: '烟灰紫', value: '#f4f3fa' },
  { label: '暖沙金', value: '#f9f6f0' },
  { label: '便签浅黄', value: '#fef3c7' },
  { label: '珊瑚浅杏', value: '#fff1e6' },
  { label: '樱花浅粉', value: '#fdf2f8' },
  { label: '深石板蓝', value: '#1e293b' },
  { label: '深海蓝', value: '#1e3a5f' },
  { label: '主题靛蓝', value: '#4f46e5' },
  { label: '墨绿强调', value: '#0f766e' },
];

/** 边框 / 线条色盘（12 色）：涵盖中性灰蓝、柔和莫兰迪边与高辨识度语义强调色。 */
export const STROKE_SWATCHES: readonly { label: string; value: string }[] = [
  { label: '无边框', value: 'transparent' },
  { label: '浅灰边', value: '#cbd5e1' },
  { label: '冷灰蓝', value: '#94a3b8' },
  { label: '石板深灰', value: '#475569' },
  { label: '深石板', value: '#1e293b' },
  { label: '主题靛蓝', value: '#4f46e5' },
  { label: '天空蓝', value: '#2563eb' },
  { label: '雾霾蓝', value: '#6495c2' },
  { label: '青绿', value: '#059669' },
  { label: '暖金', value: '#d97706' },
  { label: '珊瑚红', value: '#dc2626' },
  { label: '烟灰紫', value: '#7c3aed' },
];

/** 线条 / 边框线型三档。 */
export const STROKE_STYLES: readonly { value: 'solid' | 'dashed' | 'dotted'; label: string }[] = [
  { value: 'solid', label: '实线' },
  { value: 'dashed', label: '虚线' },
  { value: 'dotted', label: '点线' },
];

/** 图形与连线的边框粗细档位。 */
export const BORDER_WIDTH_OPTIONS: readonly number[] = [1, 1.5, 2, 3];

/** 矩形 / 圆角矩形的常用圆角档位。 */
export const CORNER_RADII: readonly { value: number; label: string }[] = [
  { value: 0, label: '直角' },
  { value: 6, label: '微圆' },
  { value: 12, label: '圆润' },
  { value: 24, label: '胶囊' },
];

/** 不透明度快捷档位。 */
export const OPACITY_PRESETS: readonly { value: number; label: string }[] = [
  { value: 1, label: '100%' },
  { value: 0.8, label: '80%' },
  { value: 0.6, label: '60%' },
  { value: 0.4, label: '40%' },
];

/** 对齐三档的显示名。 */
export const ALIGN_BUTTONS: readonly { value: 'left' | 'center' | 'right'; label: string }[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' },
];

/** 连线的粗细三档，按一下往下一档。 */
export const STROKE_WIDTHS: readonly number[] = [1, 2, 3];

export function nextStrokeWidth(current: number | undefined): number {
  const now = Number.isFinite(current) ? (current as number) : 1;
  const index = STROKE_WIDTHS.findIndex((width) => width >= now);
  return STROKE_WIDTHS[(index + 1) % STROKE_WIDTHS.length] ?? 1;
}