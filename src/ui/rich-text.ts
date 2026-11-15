/**
 * 气泡里的一行小渲染器。
 *
 * 为什么需要它：模型很爱写 `**重点**` 和 `` `代码` ``，而对话气泡是按纯文本
 * 渲染的 —— 不处理的话用户看到的就是一串星号。与其在提示词里求它别写
 * （模型不会每次都听），不如把最常见的两种标记认出来。
 *
 * 刻意只认这两种：认多了就是在手搓 Markdown 解析器，而对话气泡不需要
 * 标题、表格、链接这些东西。
 */
export type InlineKind = 'text' | 'bold' | 'code';

export interface InlineSpan {
  kind: InlineKind;
  text: string;
}

/** `**粗体**` 或 `` `代码` ``。用非贪婪匹配，避免 `**甲****乙**` 被并成一段。 */
const MARKER = /\*\*(.+?)\*\*|`([^`]+)`/gu;

export function parseInline(input: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let cursor = 0;

  const push = (kind: InlineKind, text: string): void => {
    if (text !== '') spans.push({ kind, text });
  };

  for (const match of input.matchAll(MARKER)) {
    const index = match.index;
    const bold = match[1];
    const code = match[2];

    push('text', input.slice(cursor, index));

    if (bold !== undefined) {
      push('bold', bold);
    } else if (code !== undefined) {
      push('code', code);
    }

    cursor = index + match[0].length;
  }

  push('text', input.slice(cursor));
  return spans;
}
