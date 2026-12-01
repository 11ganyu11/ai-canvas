/**
 * 「这一下回车是发送吗？」
 *
 * 中文输入法里按回车是在**选词**，不是在提交；抢着发出去就是半句话。
 * 两个判据都得看：
 * - `isComposing`：Chrome / Firefox 在选词期间给 true；
 * - `keyCode === 229`：Safari 选词时的回车带着 229，而 `key` 仍然是 'Enter'。
 */
export interface EnterKeyEvent {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

/** Enter 发送、Shift+Enter 换行；输入法选词期间一律不发送。 */
export function isSubmitEnter(event: EnterKeyEvent): boolean {
  if (event.isComposing === true) return false;
  if (event.keyCode === 229) return false;
  return event.key === 'Enter' && event.shiftKey !== true;
}