/**
 * 画布外观偏好与快捷键速查配置。
 *
 * 仅存在本机 localStorage（隐私模式下安全回落到默认值，绝不抛错）。
 */

export const CANVAS_BG_KEY = 'ai-canvas.bg.v1';

export type CanvasBackground = 'dots' | 'grid' | 'blank';

export const DEFAULT_CANVAS_BG: CanvasBackground = 'dots';

export const CANVAS_BG_OPTIONS: readonly {
  value: CanvasBackground;
  label: string;
  hint: string;
}[] = [
  { value: 'dots', label: '点阵', hint: '柔和参考点' },
  { value: 'grid', label: '方格', hint: '精细对齐网格' },
  { value: 'blank', label: '纯白', hint: '纯净演示视图' },
];

export function normalizeCanvasBackground(raw: unknown): CanvasBackground {
  if (raw === 'dots' || raw === 'grid' || raw === 'blank') return raw;
  return DEFAULT_CANVAS_BG;
}

export function loadCanvasBackground(storage?: Pick<Storage, 'getItem'>): CanvasBackground {
  try {
    const area = storage ?? globalThis.localStorage;
    return normalizeCanvasBackground(area.getItem(CANVAS_BG_KEY));
  } catch {
    return DEFAULT_CANVAS_BG;
  }
}

export function saveCanvasBackground(
  bg: CanvasBackground,
  storage?: Pick<Storage, 'setItem'>,
): void {
  try {
    const area = storage ?? globalThis.localStorage;
    area.setItem(CANVAS_BG_KEY, normalizeCanvasBackground(bg));
  } catch {
    /* 隐私模式或配额满时忽略，不影响本次会话生效 */
  }
}

export interface ShortcutEntry {
  keys: readonly string[];
  label: string;
}

/** 设置弹窗「画布与通用」中展示的常用快捷键速查表（按真实已绑定快捷键整理）。 */
export const SHORTCUT_ENTRIES: readonly ShortcutEntry[] = [
  { keys: ['V'], label: '选择工具' },
  { keys: ['H'], label: '平移抓手' },
  { keys: ['C'], label: '连线工具' },
  { keys: ['R'], label: '矩形图形' },
  { keys: ['N'], label: '新建便签' },
  { keys: ['T'], label: '新建文本' },
  { keys: ['Ctrl', 'Z'], label: '撤销' },
  { keys: ['Ctrl', 'Y'], label: '重做' },
  { keys: ['Ctrl', 'C'], label: '复制选中项' },
  { keys: ['Ctrl', 'X'], label: '剪切选中项' },
  { keys: ['Ctrl', 'V'], label: '粘贴（支持跨画布）' },
  { keys: ['Ctrl', 'A'], label: '全选画布元素' },
  { keys: ['Ctrl', 'F'], label: '搜索元素' },
  { keys: ['Del'], label: '删除选中项' },
];
