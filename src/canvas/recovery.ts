import type { CanvasDoc, CanvasPatch } from '../types/canvas';
import { parseDoc, parseLog } from './persistence';

// 仅在离开页面时仍有未提交的事务，或写入失败时，才同步保存一份恢复副本。
const key = (id: string) => 'ai-canvas.recovery.v1:' + id;

export function preserveDraft(id: string, doc: CanvasDoc, log: readonly CanvasPatch[]): void {
  try {
    localStorage.setItem(key(id), JSON.stringify({ doc, log }));
  } catch {
    // 日志可能比文档大很多，配额不足时优先保住画布。
    try { localStorage.setItem(key(id), JSON.stringify({ doc })); } catch { /* 仍可下载备份 */ }
  }
}

export function readDraft(id: string, stored?: CanvasDoc) {
  try {
    const raw = localStorage.getItem(key(id));
    if (!raw) return null;
    const data = JSON.parse(raw);
    const doc = parseDoc(data?.doc);
    if (!doc || !Number.isFinite(Date.parse(doc.updatedAt))) return null;
    // 其他标签页可能已经保存了更新的内容。
    if (stored && (stored.id !== doc.id || Date.parse(stored.updatedAt) > Date.parse(doc.updatedAt))) return null;
    return { doc, log: parseLog(data.log) };
  } catch {
    return null;
  }
}

export function clearDraft(id: string, saved?: CanvasDoc): void {
  try {
    if (saved) {
      const draft = readDraft(id);
      if (!draft || Date.parse(draft.doc.updatedAt) > Date.parse(saved.updatedAt)) return;
    }
    localStorage.removeItem(key(id));
  } catch { /* 存储可能已禁用 */ }
}
