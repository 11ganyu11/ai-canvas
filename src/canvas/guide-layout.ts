import type { CanvasElement, CanvasStoreApi, UpdateElementSpec } from '../types/canvas';
import { createCanvasStore } from './store';
import { buildBeautifySpecs } from './tidy';

export const GUIDE_ID = 'doc-canvas-guide';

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
