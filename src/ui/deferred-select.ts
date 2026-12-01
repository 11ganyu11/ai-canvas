/**
 * 「单击选中」和「双击改名」共用一个元素时，单击必须让一让。
 *
 * 浏览器的事件顺序是 click → click → dblclick，所以双击的第二下 click 会先把
 * 项目切走，改名框还没出来画面就换了。做法是单击先攒着，等过一个双击间隔
 * （220ms）没人再点才真选；双击一到就把攒着的那个取消掉。
 *
 * 抽成模块是因为这段逻辑要能测 —— 组件里 setTimeout + ref 的写法没法单测，
 * 而「取消」漏掉的表现（改名时项目被切走）只在真机上偶发。
 */

/** 两次 click 间隔小于这个值才算双击（和浏览器默认的 500ms 不同，取短一点）。 */
export const DOUBLE_CLICK_MS = 220;

export interface DeferredSelect {
  /** 攒一个选中；之前攒着的那次直接作废。 */
  later(id: string): void;
  /** 取消攒着的那次（双击改名、卸载时调）。 */
  cancel(): void;
  /** 取消并且以后不再触发 —— 组件卸载时调。 */
  dispose(): void;
  /** 是不是有一次正攒着。测试和调试用。 */
  readonly pending: boolean;
}

/**
 * @param run 攒够了要执行的动作。
 * @param delayMs 攒多久，默认 `DOUBLE_CLICK_MS`。
 */
export function createDeferredSelect(
  run: (id: string) => void,
  delayMs: number = DOUBLE_CLICK_MS,
): DeferredSelect {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  const wait = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : DOUBLE_CLICK_MS;

  const cancel = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  return {
    later(id: string): void {
      if (disposed) return;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        run(id);
      }, wait);
    },

    cancel,

    dispose(): void {
      cancel();
      disposed = true;
    },

    get pending(): boolean {
      return timer !== null;
    },
  };
}