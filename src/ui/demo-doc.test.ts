import { describe, expect, it } from 'vitest';
import { createMemoryBackend } from '../canvas/persistence';
import { loadProjectState, readProject, writeProject } from '../canvas/projects';
import { loadInitialWorkspace } from './initial-workspace';
import { saveChatState } from './chat-storage';
import { createCanvasStore } from '../canvas/store';
import { buildBeautifySpecs } from '../canvas/tidy';
import { guideLayoutSpecs, recoverTidiedGuide } from '../canvas/guide-layout';
import { tidyCanvasTool } from '../agent/tools/tidy-canvas';
import { analyzeCanvas } from '../agent/analysis';
import { guideProgress, loadDemoDoc, GUIDE_TITLE, isUntouchedLogin } from './demo-doc';
import fixture from '../../fixtures/sample-canvas.json';
import type { CanvasDoc } from '../types/canvas';

describe('画布使用指南', () => {
  it('提供原生的练习元素，首次打开不留改动或体检警告', async () => {
    const backend = createMemoryBackend();
    const state = await loadInitialWorkspace(backend, false);
    expect((await loadInitialWorkspace(backend, false)).projects).toMatchObject([{ guide: 'open' }]);
    expect(state.projects[0]?.name).toBe(GUIDE_TITLE);
    expect(state.doc.elements).toHaveLength(7);
    expect(state.log).toEqual([]);
    expect(analyzeCanvas(state.doc.elements).findings.filter(f => f.severity === 'warn')).toEqual([]);
    expect(guideProgress(state.doc, [])).toEqual([false, false, false]);
  });

  it('升级时保留旧示例，只打开一次新指南，协作房间不加入练习', async () => {
    const backend = createMemoryBackend();
    const old = await loadProjectState(backend, structuredClone(fixture) as CanvasDoc);
    expect((await loadInitialWorkspace(backend, true)).currentId).toBe(old.currentId);
    const state = await loadInitialWorkspace(backend, false);
    expect(state.projects).toHaveLength(2);
    expect(state.projects[0]).toMatchObject({ id: state.currentId, guide: 'open' });
    expect((await readProject(backend, old.projects[0]!)).doc).toEqual(old.doc);
    expect((await loadInitialWorkspace(backend, false)).projects).toEqual(state.projects);
    expect((await loadInitialWorkspace(createMemoryBackend(), true)).doc.elements).toEqual([]);
  });

  it('已经聊过的旧示例留在原项目', async () => {
    const backend = createMemoryBackend();
    const old = await loadProjectState(backend, structuredClone(fixture) as CanvasDoc);
    await saveChatState(backend, old.currentId, {
      version: 1, turn: 1, blocks: [{ kind: 'user', id: 1, turn: 1, text: '说说画布上有什么' }],
      messages: [], history: [],
    });
    const state = await loadInitialWorkspace(backend, false);
    expect(state.currentId).toBe(old.currentId);
    expect(state.chat?.blocks).toHaveLength(1);
    expect(state.projects).toHaveLength(1);
  });

  it('编辑、连线及 Agent 操作都由实际结果判定，撤销可回到上一步', async () => {
    const backend = createMemoryBackend();
    const state = await loadProjectState(backend, loadDemoDoc());
    const store = createCanvasStore({ doc: state.doc });
    const progress = () => guideProgress(store.getDoc(), store.getLog());
    store.updateElements([{ id: 'n1', patch: { text: '准备周末露营' } }], 'user');
    expect(progress()).toEqual([true, false, false]);
    store.createElements([{ type: 'connector', from: { id: 's2' }, to: { id: 's3' } }], 'user');
    expect(progress()).toEqual([true, true, false]);
    store.createElements([{ type: 'note', text: '带上帐篷', x: 0, y: 500 }], 'agent');
    expect(progress()).toEqual([true, true, true]);
    store.undo();
    expect(progress()).toEqual([true, true, false]);
    await writeProject(backend, state.currentId, store.getDoc(), store.getLog());
    const restored = await loadProjectState(backend, loadDemoDoc());
    expect(guideProgress(restored.doc, restored.log)).toEqual([true, true, false]);
    expect(restored.doc).toEqual(store.getDoc());
  });

  it('旧版登录示例只在未编辑时引导升级，不按标题识别', () => {
    const old = structuredClone(fixture) as CanvasDoc;
    expect(isUntouchedLogin(old)).toBe(true);
    expect(isUntouchedLogin({ ...old, id: 'my-canvas' })).toBe(false);
    expect(isUntouchedLogin({ ...old, viewport: { x: 5, y: 0, zoom: 1 } })).toBe(false);
    old.elements.find(el => el.type === 'note')!.text = '保留我的内容';
    expect(isUntouchedLogin(old)).toBe(false);
  });

  it('能从已保存的旧版误整理中恢复完整练习，保留新增内容且只恢复一次', async () => {
    const backend = createMemoryBackend();
    const state = await loadInitialWorkspace(backend, false);
    const store = createCanvasStore({ doc: state.doc });
    store.updateElements([{ id: 'n1', patch: { text: '周末出游' } }]);
    store.createElements([{ type: 'connector', from: { id: 's2' }, to: { id: 's3' } }]);
    store.createElements([{ type: 'note', text: '周五分享', x: 218, y: 402 }], 'agent');
    const before = store.listElements();
    store.updateElements(buildBeautifySpecs(before).specs);
    const broken = store.listElements();
    await writeProject(backend, state.currentId, store.getDoc(), store.getLog());
    const loaded = await loadInitialWorkspace(backend, false);
    const reopened = createCanvasStore({ doc: loaded.doc, log: loaded.log });
    expect(recoverTidiedGuide(reopened)).toBe(true);
    const layout = (elements: CanvasDoc['elements']) => elements.map(({ meta, ...rest }) => rest);
    expect(layout(reopened.listElements())).toEqual(layout(before));
    expect(guideProgress(reopened.getDoc(), reopened.getLog())).toEqual([true, true, true]);
    expect(recoverTidiedGuide(reopened)).toBe(false);
    reopened.undo();
    expect(reopened.listElements()).toEqual(broken);
  });

  it('后续有改动时不自动回滚，手动归位保留便签内容和新增元素', () => {
    const template = loadDemoDoc();
    const store = createCanvasStore({ doc: template });
    expect(guideLayoutSpecs(store, template.elements)).toEqual([]);
    store.updateElements(buildBeautifySpecs(store.listElements()).specs);
    store.updateElements([{ id: 'n1', patch: { text: '整理后写的文字' } }]);
    store.createElements([{ type: 'note', text: '另一张便签', x: 10, y: 650 }]);
    const added = store.listElements().find(el => el.meta.createdBy !== 'system:guide');
    expect(recoverTidiedGuide(store)).toBe(false);
    store.updateElements(guideLayoutSpecs(store, template.elements));
    expect(store.getElement('n1')).toMatchObject({ x: 340, y: 106, text: '整理后写的文字' });
    expect(store.getElement(added!.id)).toEqual(added);
    expect(guideLayoutSpecs(store, template.elements)).toEqual([]);
  });

  it('不会把普通多选移动当成误整理，也不会让 AI 重排练习', async () => {
    const store = createCanvasStore({ doc: loadDemoDoc() });
    store.updateElements([{ id: 's1', patch: { x: 1 } }, { id: 's2', patch: { x: 2 } }]);
    expect(recoverTidiedGuide(store)).toBe(false);
    const before = store.getDoc();
    const result = await tidyCanvasTool.execute({}, { canvas: store, actor: 'agent:local', now: () => new Date() });
    expect(result).toMatchObject({ ok: true, patch: null });
    expect(store.getDoc()).toBe(before);
    const ordinary = createCanvasStore({ doc: { ...before, id: 'ordinary' } });
    ordinary.updateElements(buildBeautifySpecs(ordinary.listElements()).specs);
    expect(recoverTidiedGuide(ordinary)).toBe(false);
    expect(guideLayoutSpecs(ordinary, before.elements)).toEqual([]);
  });
});
