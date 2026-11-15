import { describe, expect, it } from 'vitest';

import { parseInline } from './rich-text';

/**
 * 这一层的唯一职责：**别让 Markdown 标记原样出现在气泡里**。
 *
 * 真模型很爱写 `**重点**`，而我们是按纯文本渲染的，用户看到的就是
 * 一串星号。与其求模型别写，不如把最常见的两种标记认出来。
 */
describe('parseInline', () => {
  it('没有标记时原样返回一段文本', () => {
    expect(parseInline('已经改好了')).toEqual([{ kind: 'text', text: '已经改好了' }]);
  });

  it('认出 **粗体**', () => {
    expect(parseInline('已经**有一个**便签了')).toEqual([
      { kind: 'text', text: '已经' },
      { kind: 'bold', text: '有一个' },
      { kind: 'text', text: '便签了' },
    ]);
  });

  it('认出 `代码`', () => {
    expect(parseInline('用 `relativeTo` 指向它')).toEqual([
      { kind: 'text', text: '用 ' },
      { kind: 'code', text: 'relativeTo' },
      { kind: 'text', text: ' 指向它' },
    ]);
  });

  it('粗体和代码可以混在一句里', () => {
    expect(parseInline('**a** 和 `b`')).toEqual([
      { kind: 'bold', text: 'a' },
      { kind: 'text', text: ' 和 ' },
      { kind: 'code', text: 'b' },
    ]);
  });

  it('落单的星号原样留着（不能吃掉乘号之类的东西）', () => {
    expect(parseInline('2 * 3 = 6')).toEqual([{ kind: 'text', text: '2 * 3 = 6' }]);
  });

  it('只有一个星号结尾时不当成粗体', () => {
    expect(parseInline('**没有收尾')).toEqual([{ kind: 'text', text: '**没有收尾' }]);
  });

  it('空字符串返回空数组', () => {
    expect(parseInline('')).toEqual([]);
  });

  it('换行留在文本里（气泡用 white-space: pre-wrap 渲染）', () => {
    expect(parseInline('第一行\n第二行')).toEqual([{ kind: 'text', text: '第一行\n第二行' }]);
  });

  it('相邻的粗体不会互相吞掉', () => {
    expect(parseInline('**甲****乙**')).toEqual([
      { kind: 'bold', text: '甲' },
      { kind: 'bold', text: '乙' },
    ]);
  });

  it('代码里的星号不当作粗体', () => {
    expect(parseInline('`a**b`')).toEqual([{ kind: 'code', text: 'a**b' }]);
  });

  it('不产生空片段', () => {
    for (const span of parseInline('**a** b `c`')) {
      expect(span.text).not.toBe('');
    }
  });
});
