import { createCanvasStore } from '../canvas/store';
import type { CanvasDoc, CanvasPatch, CanvasStoreApi, PatchOp } from '../types/canvas';
import type { AgentEvent, AgentMessage, ExecutionRecord, PendingAction } from './protocol';

/** 一轮的工具、上下文、模型回执都使用副本，真实画布只接收最终差异。 */
export function beginReview(store: CanvasStoreApi, messages: AgentMessage[]) {
  const base = store.getDoc();
  const canvas = createCanvasStore({ doc: structuredClone(base), log: store.getLog() });
  canvas.setSelection(store.getSelection());
  return {
    base, canvas, messages: [...messages], start: messages.length,
    events: [] as AgentEvent[],
  };
}

export type TurnReview = ReturnType<typeof beginReview>;

/** 跨步骤合并同一元素的变化，跳过临时创建又删除的元素。 */
function changes(base: CanvasDoc, final: CanvasDoc): PatchOp[] {
  const before = new Map(base.elements.map(el => [el.id, el]));
  const ops: PatchOp[] = [];
  for (const el of final.elements) {
    const old = before.get(el.id);
    if (!old) ops.push({ kind: 'add', element: el });
    else {
      before.delete(el.id);
      const { meta: _old, ...a } = old;
      const { meta: _new, ...b } = el;
      if (JSON.stringify(a) !== JSON.stringify(b)) ops.push({ kind: 'update', before: old, after: el });
    }
  }
  for (const element of before.values()) ops.push({ kind: 'remove', element });
  return ops;
}

export function reviewAction(draft: TurnReview, record: ExecutionRecord, id: string, createdAt: string): PendingAction | null {
  const doc = draft.canvas.getDoc();
  const first = record.patches[0];
  if (!first) return null;
  const ops = changes(draft.base, doc);
  if (!ops.length) return null;
  const calls = record.toolCalls.filter(c => c.patch?.ops.length);
  const counts = { add: 0, update: 0, remove: 0 };
  for (const op of ops) counts[op.kind]++;
  const summary = [counts.add && `新增 ${counts.add}`, counts.update && `修改 ${counts.update}`,
    counts.remove && `删除 ${counts.remove}`].filter(Boolean).join(' · ');
  const patch = { ...first, ops, summary, toolName: calls.length > 1 ? '应用整轮方案' : first.toolName };
  const warnings = record.toolCalls.flatMap(c => c.result && !c.result.ok ? [c.title + ' · ' + c.result.message] : []);
  const call = calls[0]!;
  return {
    id, createdAt, estimatedOps: ops.length, preview: summary,
    call: { id: call.callId, name: call.name, arguments: call.arguments },
    tool: { name: call.name, title: calls.length === 1 ? call.title : '整轮方案', description: summary,
      risk: counts.remove > 0 ? 'high' : 'medium' },
    review: { doc, patch, steps: calls.length, instruction: record.instruction, warnings },
  };
}

export function commitReview(store: CanvasStoreApi, draft: TurnReview, patch: CanvasPatch, now: string): CanvasPatch | null {
  const current = store.getDoc();
  // 平移与缩放可继续。项目切换、用户编辑或协作更新使整轮预览过期。
  if (current.id !== draft.base.id || current.elements !== draft.base.elements) return null;
  const applied = { ...patch, createdAt: now };
  store.applyUserPatch(applied);
  const selection = store.getSelection();
  if (selection.some(id => !store.getElement(id))) store.setSelection(selection.filter(id => store.getElement(id)));
  return applied;
}
