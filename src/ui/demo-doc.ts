import fixture from '../../fixtures/sample-canvas.json';
import { GUIDE_ID } from '../canvas/guide-layout';
import { createEmptyDoc, type CanvasDoc, type CanvasPatch, type ConnectorElement, type ShapeElement } from '../types/canvas';

export { GUIDE_ID };
export const GUIDE_TITLE = '画布使用指南';
export const GUIDE_PROMPT = '加个便签：周五前和团队分享初稿';
const NOTE_TEXT = '双击这里，写下你的想法';

/** 练习直接使用普通画布元素，输入、连线、撤销和保存都走正式编辑器。 */
export function loadDemoDoc(): CanvasDoc {
  const doc = createEmptyDoc(GUIDE_ID, GUIDE_TITLE);
  const meta = { createdAt: doc.updatedAt, updatedAt: doc.updatedAt, createdBy: 'system:guide' };
  function node(index: number, text: string, fill: string, stroke: string, color: string): ShapeElement {
    return {
      id: 's' + index, type: 'shape', shape: 'rounded', text, z: 10 + index,
      x: 40 + (index - 1) * 150, y: 310, width: 106, height: 52, rotation: 0,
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
  doc.elements = [
    arrow(1, 's1', 's2'), arrow(2, 's3', 's4'),
    node(1, '构思', '#4f46e5', '#4338ca', '#ffffff'),
    node(2, '计划', '#eef2ff', '#abb7f8', '#3730a3'),
    node(3, '执行', '#ecf6ff', '#98c8ee', '#1c5689'),
    node(4, '完成', '#e6f8f2', '#8ad5bf', '#11634e'),
    {
      id: 'n1', type: 'note', text: NOTE_TEXT, z: 20, x: 340, y: 106, width: 256, height: 94, rotation: 0,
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
