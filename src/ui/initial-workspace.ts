import type { DocBackend } from '../canvas/persistence';
import { loadProjectState, makeProjectId, writeIndex, writeProject, type ProjectMeta, type ProjectState } from '../canvas/projects';
import { createEmptyDoc } from '../types/canvas';
import { GUIDE_LAYOUT, recoverTidiedGuide, upgradeGuideDoc } from '../canvas/guide-layout';
import { createCanvasStore } from '../canvas/store';
import { loadChatState, type PersistedChatState } from './chat-storage';
import { GUIDE_ID, isUntouchedLogin, loadDemoDoc } from './demo-doc';

/** 首次加载和切换项目使用同一条升级路径，由调用方统一保存项目清单。 */
export async function prepareGuideProject(
  backend: DocBackend, meta: ProjectMeta, loaded: Pick<ProjectState, 'doc' | 'log'>,
) {
  let { doc, log } = loaded;
  if (doc.id !== GUIDE_ID || meta.guideLayout === GUIDE_LAYOUT) return { doc, log, meta };
  if (!meta.guideLayout && log.length) {
    const store = createCanvasStore({ doc, log });
    if (recoverTidiedGuide(store)) {
      doc = store.getDoc();
      log = store.getLog();
    }
  }
  doc = upgradeGuideDoc(doc, loadDemoDoc().elements, meta.guideLayout);
  if (doc !== loaded.doc) await writeProject(backend, meta.id, doc, log);
  const updated: ProjectMeta = {
    ...meta, guide: meta.guide ?? 'open', guideLayout: GUIDE_LAYOUT, elementCount: doc.elements.length,
  };
  return { doc, log, meta: updated };
}

export async function loadInitialWorkspace(
  backend: DocBackend,
  inRoom: boolean,
): Promise<ProjectState & { chat: PersistedChatState | null }> {
  const fallback = inRoom ? createEmptyDoc() : loadDemoDoc();
  const state = await loadProjectState(backend, fallback);
  const chat = await loadChatState(backend, state.currentId);
  if (inRoom) return { ...state, chat };

  // 旧版只留下了初始示例时，新建独立的指南，不改写示例或带入它的聊天。
  const hasChat = chat && (chat.turn || chat.blocks.length || chat.messages.length || chat.history.length);
  if (state.projects.length === 1 && !state.log.length && !hasChat && isUntouchedLogin(state.doc)) {
    const id = makeProjectId();
    const meta: ProjectMeta = {
      id, name: fallback.title, createdAt: fallback.updatedAt, updatedAt: fallback.updatedAt,
      elementCount: fallback.elements.length, guide: 'open', guideLayout: GUIDE_LAYOUT,
    };
    const projects = [meta, ...state.projects];
    await writeProject(backend, id, fallback, []);
    await writeIndex(backend, projects, id);
    return { projects, currentId: id, doc: fallback, log: [], source: 'fallback', chat: null };
  }

  const current = state.projects.find(p => p.id === state.currentId)!;
  const ready = await prepareGuideProject(backend, current, state);
  if (ready.meta !== current) {
    state.doc = ready.doc;
    state.log = ready.log;
    state.projects = state.projects.map(p => p === current ? ready.meta : p);
    await writeIndex(backend, state.projects, state.currentId);
  }
  return { ...state, chat };
}
