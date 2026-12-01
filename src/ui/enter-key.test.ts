import { describe, expect, it } from 'vitest';

import { isSubmitEnter } from './enter-key';

describe('回车是发送还是选词', () => {
  it('普通回车是发送', () => {
    expect(isSubmitEnter({ key: 'Enter' })).toBe(true);
  });

  it('Shift+Enter 是换行，不发送', () => {
    expect(isSubmitEnter({ key: 'Enter', shiftKey: true })).toBe(false);
  });

  it('输入法选词中（isComposing）回车不发送', () => {
    expect(isSubmitEnter({ key: 'Enter', isComposing: true })).toBe(false);
  });

  it('Safari 的选词回车带 keyCode 229，也不发送', () => {
    expect(isSubmitEnter({ key: 'Enter', keyCode: 229 })).toBe(false);
  });

  it('别的键都不算', () => {
    expect(isSubmitEnter({ key: 'a' })).toBe(false);
    expect(isSubmitEnter({ key: 'Escape' })).toBe(false);
  });
});