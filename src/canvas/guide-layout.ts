import { isGeometric, type CanvasDoc, type CanvasElement, type CanvasStoreApi, type UpdateElementSpec } from '../types/canvas';
import { createCanvasStore } from './store';
import { buildBeautifySpecs } from './tidy';

export const GUIDE_ID = 'doc-canvas-guide';
export const GUIDE_LAYOUT = 3;

const oldSubtitles = new Set([
  '这些说明和下方流程图都是画布元素，可以选中、移动和编辑。',
  '滚轮：缩放画布　·　按住鼠标中键并拖动：平移画布　·　Ctrl+Z：撤销',
]);
const isShortcut = (el: CanvasElement) => el.id.startsWith('g-key-') || el.id.startsWith('g-action-');

/** 将旧版指南迁到原生元素布局，补上新说明并保留已有文字、进度和额外元素。 */
export function upgradeGuideDoc(doc: CanvasDoc, template: readonly CanvasElement[], version?: 2 | 3): CanvasDoc {
  if (doc.id !== GUIDE_ID || version === GUIDE_LAYOUT) return doc;
  const originals = new Map(template.map(el => [el.id, el]));
  const subtitle = doc.elements.find(el => el.id === 'g-subtitle');
  const replaceSubtitle = subtitle?.type === 'text' && subtitle.meta.createdBy === 'system:guide' &&
    !subtitle.meta.updatedBy && oldSubtitles.has(subtitle.text) && !doc.elements.some(isShortcut);
  // 原生指南只替换默认提示。用户删除或改写过的提示、移动过的练习均留在原处。
  if (version === 2 && !replaceSubtitle) return doc;
  const legacyText: Record<string, string> = {
    'g-step1': '01  写下一个想法\n双击右侧便签编辑，Enter 保存；拖动便签可以移动它。',
    'g-step2': '02  补上流程中的连线\n按 C 或选连线工具，再依次点击「计划」和「执行」。',
    'g-step3': '03  请 AI 添加一张便签\n在左侧进度区填入示例，再到对话框发送。',
    'g-detail2': '按 C 切到连线工具，再点「计划」和「执行」。',
    'g-detail3': '左侧点「填入 AI 练习指令」，再到对话框按 Enter 发送。',
  };
  const elements = doc.elements.filter(el => !replaceSubtitle || el !== subtitle).map(current => {
    const original = originals.get(current.id);
    if (!original || current.meta.createdBy !== 'system:guide' || current.type !== original.type) return current;
    if (!isGeometric(current) || !isGeometric(original)) return current;
    if (current.type === 'text' && original.type === 'text' && !current.meta.updatedBy &&
        (current.text === original.text || current.text === legacyText[current.id])) {
      return { ...original, meta: current.meta };
    }
    if (version === 2) return current;
    return { ...current, x: original.x, y: original.y, width: original.width, height: original.height, rotation: original.rotation };
  });
  const ids = new Set(elements.map(el => el.id));
  elements.push(...template.filter(el => !ids.has(el.id) &&
    (isShortcut(el) ? !subtitle || replaceSubtitle : version !== 2)));
  elements.sort((a, b) => a.z - b.z);
  return { ...doc, elements, updatedAt: new Date().toISOString() };
}

/** 只恢复排版字段，不重建元素，也不改文字、标签、链接或层级。 */
function layoutOf(el: CanvasElement): UpdateElementSpec {
  if (el.type === 'connector') {
    const { id, from, to, routing, style } = el;
    return { id, patch: { from, to, routing, style } };
  }
  const { id, x, y, width, height, style } = el;
  return { id, patch: { x, y, width, height, style } };
}

/** 手动归位只处理仍然存在的原始练习，保留用户和 AI 后续添加的内容。 */
export function guideLayoutSpecs(store: CanvasStoreApi, template: readonly CanvasElement[]): UpdateElementSpec[] {
  if (store.getDoc().id !== GUIDE_ID) return [];
  const specs: UpdateElementSpec[] = [];
  for (const original of template) {
    const current = store.getElement(original.id);
    if (current?.type !== original.type || current.meta.createdBy !== 'system:guide') continue;
    const target = layoutOf(original);
    if (current.type === 'connector' && original.type === 'connector') {
      // 已经改接到其他元素的连线，不要把端点接回去。
      if (current.from.kind !== 'element' || current.to.kind !== 'element' ||
          original.from.kind !== 'element' || original.to.kind !== 'element' ||
          current.from.elementId !== original.from.elementId || current.to.elementId !== original.to.elementId) continue;
    }
    if (JSON.stringify(layoutOf(current)) !== JSON.stringify(target)) specs.push(target);
  }
  return specs;
}

/**
 * 旧版整理没有专属标记。仅当最后一次操作能从整理前的快照精确重现，
 * 且画布仍和整理结果一致，才恢复那次排版。恢复本身可一步撤销。
 */
export function recoverTidiedGuide(store: CanvasStoreApi): boolean {
  const doc = store.getDoc();
  if (doc.id !== GUIDE_ID) return false;
  const last = store.getLog().at(-1);
  if (!last || last.source !== 'user' || last.ops.length < 2) return false;
  try {
    const previous = new Map<string, CanvasElement>();
    for (const op of last.ops) {
      if (op.kind !== 'update' || op.before.id !== op.after.id ||
          JSON.stringify(store.getElement(op.after.id)) !== JSON.stringify(op.after)) return false;
      previous.set(op.before.id, op.before);
    }
    if (![...previous.values()].some(el => el.meta.createdBy === 'system:guide')) return false;
    const elements = doc.elements.map(el => previous.get(el.id) ?? el);
    const replay = createCanvasStore({ doc: { ...doc, elements } });
    const { specs } = buildBeautifySpecs(elements);
    if (specs.length !== previous.size) return false;
    const result = replay.updateElements(specs, 'user');
    // 每次重放都会生成新的时间戳与操作者。
    const withoutMeta = (key: string, value: unknown) => key === 'meta' ? undefined : value;
    if (JSON.stringify(result.ops, withoutMeta) !== JSON.stringify(last.ops, withoutMeta)) return false;
    store.updateElements([...previous.values()].map(layoutOf), 'system');
    return true;
  } catch {
    // 旧日志可能不完整，无法验证时保留现状，仍可手动恢复指南。
    return false;
  }
}
