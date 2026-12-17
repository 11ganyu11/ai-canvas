import type { DocBackend } from '../canvas/persistence';
import { loadProjectState, makeProjectId, writeIndex, writeProject, type ProjectMeta, type ProjectState } from '../canvas/projects';
import { createEmptyDoc } from '../types/canvas';
import { loadChatState, type PersistedChatState } from './chat-storage';
import { GUIDE_ID, isUntouchedLogin, loadDemoDoc } from './demo-doc';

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
      elementCount: fallback.elements.length, guide: 'open',
    };
    const projects = [meta, ...state.projects];
    await writeProject(backend, id, fallback, []);
    await writeIndex(backend, projects, id);
    return { projects, currentId: id, doc: fallback, log: [], source: 'fallback', chat: null };
  }

  if (state.doc.id === GUIDE_ID && !state.projects.some(p => p.id === state.currentId && p.guide)) {
    state.projects = state.projects.map(p => p.id === state.currentId ? { ...p, guide: 'open' } : p);
    await writeIndex(backend, state.projects, state.currentId);
  }
  return { ...state, chat };
}
