import { describe, expect, it } from 'vitest';
import { createMemoryBackend } from '../canvas/persistence';
import { loadProjectState, readProject, writeIndex, writeProject } from '../canvas/projects';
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
    expect(state.doc.elements).toHaveLength(20);
    expect(state.doc.elements.filter(el => el.type === 'text')).toHaveLength(13);
    for (const [id, gesture, action] of [
      ['zoom', '鼠标滚轮', '缩放'], ['pan', '按住鼠标中键拖动', '平移'], ['undo', 'Ctrl + Z', '撤销'],
    ]) {
      expect(state.doc.elements.find(el => el.id === 'g-key-' + id)).toMatchObject({
        type: 'text', text: gesture, meta: { createdBy: 'system:guide' },
      });
      expect(state.doc.elements.find(el => el.id === 'g-action-' + id)).toMatchObject({ type: 'text', text: action });
    }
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

  it('把已存在的旧指南升级为真实说明元素并保留练习进度与用户内容', async () => {
    const backend = createMemoryBackend();
    const state = await loadInitialWorkspace(backend, false);
    await writeIndex(backend, state.projects.map(({ guideLayout: _layout, ...project }) => project), state.currentId);
    const legacy = loadDemoDoc();
    legacy.elements = legacy.elements.filter(el => !el.id.startsWith('g-'));
    legacy.elements = legacy.elements.map(el => {
      if (el.id === 'n1') return { ...el, text: '我的便签内容', x: 340, y: 52 };
      if (el.id === 's1' && el.type === 'shape') return { ...el, x: 40, y: 212 };
      return el;
    });
    legacy.elements.push({
      id: 'user-note', type: 'note', text: '保留我的新内容', z: 30, x: 20, y: 500, width: 180, height: 80,
      rotation: 0, style: {}, meta: { createdAt: legacy.updatedAt, updatedAt: legacy.updatedAt, createdBy: 'user:local' },
    });
    await writeProject(backend, state.currentId, legacy, []);
    const migrated = await loadInitialWorkspace(backend, false);
    expect(migrated.doc.elements).toHaveLength(21);
    expect(migrated.doc.elements.find(el => el.id === 'g-title')?.type).toBe('text');
    expect(migrated.doc.elements.find(el => el.id === 'n1')).toMatchObject({ text: '我的便签内容', x: 430, y: 150 });
    expect(migrated.doc.elements.find(el => el.id === 's1')).toMatchObject({ x: 430, y: 322 });
    expect(migrated.doc.elements.find(el => el.id === 'user-note')).toMatchObject({ text: '保留我的新内容', x: 20, y: 500 });
    const movedTitle = migrated.doc.elements.map(el => el.id === 'g-title' && el.type === 'text' ? { ...el, x: 222 } : el);
    await writeProject(backend, migrated.currentId, { ...migrated.doc, elements: movedTitle }, migrated.log);
    expect((await loadInitialWorkspace(backend, false)).doc.elements.find(el => el.id === 'g-title')).toMatchObject({ x: 222 });
  });

  it.each(['默认', '改写', '删除'])('升级原生指南时尊重用户对提示和练习的修改（%s）', async mode => {
    const backend = createMemoryBackend();
    const state = await loadInitialWorkspace(backend, false);
    const doc = state.doc;
    doc.elements = doc.elements.filter(el => !/^g-(key|action)-/.test(el.id) && el.id !== 's4');
    const title = doc.elements.find(el => el.id === 'g-title');
    if (title?.type !== 'text') throw new Error('缺少标题');
    Object.assign(title, { x: 40, y: 34, width: 580 });
    const text = mode === '默认' ? '滚轮：缩放画布　·　按住鼠标中键并拖动：平移画布　·　Ctrl+Z：撤销' : '自定义提示';
    if (mode !== '删除') doc.elements.push({ ...title, id: 'g-subtitle', text, x: 42, y: 88, width: 860, height: 32 });
    const store = createCanvasStore({ doc });
    store.updateElements([{ id: 'n1', patch: { x: 530, text: '我的练习' } }]);
    await writeProject(backend, state.currentId, store.getDoc(), store.getLog());
    await writeIndex(backend, [{ ...state.projects[0]!, guideLayout: 2 }], state.currentId);
    const ready = await loadInitialWorkspace(backend, false);
    const elements = ready.doc.elements;
    expect(ready.projects[0]).toMatchObject({ guideLayout: 3, elementCount: elements.length });
    expect(elements.some(el => el.id === 'g-key-pan')).toBe(mode === '默认');
    expect(elements.some(el => el.id === 'g-subtitle')).toBe(mode === '改写');
    expect(elements.some(el => el.id === 's4')).toBe(false);
    expect(elements.find(el => el.id === 'n1')).toMatchObject({ x: 530, text: '我的练习' });
    expect(ready.log).toEqual(store.getLog());
    expect((await loadInitialWorkspace(backend, false)).doc).toEqual(ready.doc);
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
    const loaded = await readProject(backend, state.projects[0]!);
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
    expect(store.getElement('n1')).toMatchObject({ x: 430, y: 150, text: '整理后写的文字' });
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
