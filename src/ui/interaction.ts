import type { ToolMode } from './tool-mode';

/**
 * 指针事件「这一下该不该当成拖动」的判据。
 *
 * 这三条曾经散在 `CanvasView.tsx` 的各个 handler 里，写错了不会报错 ——
 * 只表现为「右键也能把元素拖走」「放置模式下双击进去就出不来了」。
 * 抽出来是为了能测：判断本身是纯的，跟组件、DOM 都没关系。
 */

export const LEFT_BUTTON = 0;
export const MIDDLE_BUTTON = 1;
export const RIGHT_BUTTON = 2;

/** 只有左键是「拖动元素 / 拖连线 / 改大小」，右键归菜单、中键归平移。 */
export function canDrag(button: number): boolean {
  return button === LEFT_BUTTON;
}

/** 改大小和拖动同一条规则，单独一个名字方便读。 */
export function canResize(button: number): boolean {
  return button === LEFT_BUTTON;
}

/** 双击进编辑只在选择模式下成立；其它模式下双击是「再放一个」。 */
export function doubleClickEdits(mode: ToolMode): boolean {
  return mode === 'select';
}

/** 左键按住才能开始框选（中键平移、右键菜单都不该起选框）。 */
export function canMarquee(button: number): boolean {
  return button === LEFT_BUTTON;
}
/**
 * 上一轮还没跑完时，按钮/确认卡再来一次要不要接。
 *
 * 不接的理由不是「怕重复」—— 是 ChatPanel 的 `pump` 没有重入保护，
 * 两个循环同时往同一个 blocks 数组里追加，顺序和 busy 标记都会乱。
 */
export function acceptsResponse(busy: boolean): boolean {
  return !busy;
}
