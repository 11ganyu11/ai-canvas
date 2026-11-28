/**
 * 卡片上的按钮点下去之后。
 *
 * 分成两条路，因为它们的「慢」不一样：
 * - `ask`：把一句话塞回对话 —— 要经过模型，慢，但能继续做复杂的事；
 * - `canvas`：本地直接执行 —— 撤销、选中。**不经过模型**，点完就到。
 *
 * 第二条是这套卡片真正的价值：演示时「点一下就把活干了」，而不是「再聊一轮」。
 * 所以这里的函数要有返回值 —— 界面得把「干了什么」说出来，否则用户点完
 * 看到画布变了一下，不知道是自己点错了还是它干的。
 */
import type { CanvasStoreApi, ElementId } from '../types/canvas';
import type { SurfaceAction } from '../agent/surface/catalog';

export interface CanvasActionOutcome {
  /** 界面要不要给一句反馈。 */
  message: string;
  /** false = 什么也没发生（撤销栈空 / 元素都没了），界面用灰一点的语气。 */
  changed: boolean;
}

/**
 * 执行一条本地动作。
 *
 * 不抛异常：按钮点下去炸出一片红字是最糟的反馈 —— 用户会以为整个页面坏了。
 */
export function runCanvasAction(store: CanvasStoreApi, action: SurfaceAction): CanvasActionOutcome {
  if (action.kind !== 'canvas') {
    return { message: '', changed: false };
  }
  if (action.command === 'undo') {
    const patch = store.undo();
    if (patch === null) return { message: '没有可撤销的了。', changed: false };
    return { message: '撤销了一步。', changed: true };
  }
  if (action.command === 'select') {
    const wanted = action.ids ?? [];
    if (wanted.length === 0) return { message: '这张卡没说要选哪个元素。', changed: false };
    const alive = new Set<string>(store.listElements().map((el) => el.id));
    const ids: ElementId[] = wanted.filter((id) => alive.has(id));
    if (ids.length === 0) {
      return { message: '这些元素已经不在了 —— 这张卡可能是之前画的。', changed: false };
    }
    store.setSelection(ids);
    const missing = wanted.length - ids.length;
    return {
      message: missing > 0 ? `选中了 ${ids.length} 个（另外 ${missing} 个已经不在了）。` : `选中了 ${ids.length} 个元素。`,
      changed: true,
    };
  }
  return { message: '这张卡上的按钮没说要做什么。', changed: false };
}