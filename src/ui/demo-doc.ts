import fixture from '../../fixtures/sample-canvas.json';
import { GUIDE_ID } from '../canvas/guide-layout';
import { createEmptyDoc, type CanvasDoc, type CanvasPatch, type ConnectorElement, type ShapeElement, type TextElement } from '../types/canvas';

export { GUIDE_ID };
export const GUIDE_TITLE = '画布使用指南';
export const GUIDE_PROMPT = '加个便签：周五前和团队分享初稿';
const NOTE_TEXT = '双击这里，写下你的想法';

/** 教学文字与练习图形共用真实的画布数据和编辑操作。 */
export function loadDemoDoc(): CanvasDoc {
  const doc = createEmptyDoc(GUIDE_ID, GUIDE_TITLE);
  const meta = { createdAt: doc.updatedAt, updatedAt: doc.updatedAt, createdBy: 'system:guide' };
  function node(index: number, text: string, fill: string, stroke: string, color: string): ShapeElement {
    return {
      id: 's' + index, type: 'shape', shape: 'rounded', text, z: 10 + index,
      x: 430 + (index - 1) * 135, y: 322, width: 110, height: 52, rotation: 0,
      style: { fill, stroke, strokeWidth: 1.5, color, fontSize: 16, fontWeight: 'bold', textAlign: 'center', cornerRadius: 14 },
      meta: { ...meta },
    };
  }
  function arrow(index: number, from: string, to: string): ConnectorElement {
    return {
      id: 'c' + index, type: 'connector', z: index, routing: 'straight', label: '',
      from: { kind: 'element', elementId: from, anchor: 'right' },
      to: { kind: 'element', elementId: to, anchor: 'left' },
      style: { stroke: '#8794b2', strokeWidth: 2, arrowEnd: true }, meta: { ...meta },
    };
  }
  function instruction(id: string, text: string, x: number, y: number, width: number, height: number, fontSize: number, fontWeight: 'normal' | 'bold' = 'normal'): TextElement {
    return {
      id, type: 'text', text, z: 1, x, y, width, height, rotation: 0,
      style: { color: fontWeight === 'bold' ? '#24324a' : '#52617a', fontSize, fontWeight, textAlign: 'center' },
      meta: { ...meta },
    };
  }
  function shortcut(id: string, gesture: string, action: string, x: number, width: number): TextElement[] {
    const key = instruction('g-key-' + id, gesture, x, 80, width, 32, 15, 'bold');
    key.style = { ...key.style, fill: '#eef2ff', color: '#4338a5', cornerRadius: 7 };
    return [key, instruction('g-action-' + id, action, x + width + 2, 80, 52, 32, 15)];
  }
  doc.elements = [
    arrow(1, 's1', 's2'), arrow(2, 's3', 's4'),
    node(1, '构思', '#4f46e5', '#4338ca', '#ffffff'),
    node(2, '计划', '#eef2ff', '#abb7f8', '#3730a3'),
    node(3, '执行', '#ecf6ff', '#98c8ee', '#1c5689'),
    node(4, '完成', '#e6f8f2', '#8ad5bf', '#11634e'),
    instruction('g-title', '画布使用指南', 340, 20, 280, 48, 28, 'bold'),
    ...shortcut('zoom', '鼠标滚轮', '缩放', 214, 84),
    ...shortcut('pan', '按住鼠标中键拖动', '平移', 382, 144),
    ...shortcut('undo', 'Ctrl + Z', '撤销', 610, 82),
    instruction('g-step1', '01  写下一个想法', 42, 154, 350, 30, 18, 'bold'),
    instruction('g-detail1', '双击右侧便签编辑，按 Enter 保存。\n拖动便签可以移动它。', 42, 185, 350, 50, 15),
    instruction('g-step2', '02  补上流程中的连线', 42, 302, 350, 30, 18, 'bold'),
    instruction('g-detail2', '按 C 切到连线工具，\n依次点击「计划」和「执行」。', 42, 333, 350, 50, 15),
    instruction('g-step3', '03  让助手添加便签', 42, 462, 350, 30, 18, 'bold'),
    instruction('g-detail3', '在左侧点击「填入 AI 练习指令」，\n再到对话框按 Enter 发送。', 42, 493, 350, 50, 15),
    {
      id: 'n1', type: 'note', text: NOTE_TEXT, z: 20, x: 430, y: 150, width: 256, height: 94, rotation: 0,
      style: { fill: '#fff6cf', stroke: '#ebce7b', strokeWidth: 1.5, cornerRadius: 14, color: '#774917',
        fontSize: 16, textAlign: 'center', fontWeight: 'bold' },
      meta: { ...meta },
    },
  ];
  return doc;
}

/** 只有原版或已美化的出厂登录示例才需要引导。用户操作会改变时间戳或留下日志。 */
export function isUntouchedLogin(doc: CanvasDoc): boolean {
  if (doc.id !== fixture.id || doc.title !== fixture.title || doc.updatedAt !== fixture.updatedAt) return false;
  const { x, y, zoom } = doc.viewport;
  if (x !== 0 || y !== 0 || zoom !== 1 || doc.elements.length !== fixture.elements.length) return false;
  return doc.elements.every((el, i) => {
    const old = fixture.elements[i]!;
    return el.id === old.id && el.type === old.type && el.meta.updatedAt === old.meta.updatedAt &&
      (el.type === 'connector' ? el.label === old.label : el.text === old.text);
  });
}

export function guideProgress(doc: CanvasDoc, log: readonly CanvasPatch[]): [boolean, boolean, boolean] {
  const edited = doc.elements.some(el => el.type === 'note' && el.id === 'n1' && el.text.trim() !== '' && el.text.trim() !== NOTE_TEXT);
  const linked = doc.elements.some(el => el.type === 'connector' &&
    el.from.kind === 'element' && el.from.elementId === 's2' &&
    el.to.kind === 'element' && el.to.elementId === 's3');
  const ids = new Set(doc.elements.map(el => el.id));
  const generated = log.some(patch => patch.source === 'agent' &&
    patch.ops.some(op => op.kind === 'add' && ids.has(op.element.id)));
  return [edited, linked, generated];
}
