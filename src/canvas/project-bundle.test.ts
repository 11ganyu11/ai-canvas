import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createEmptyDoc, type CanvasDoc } from '../types/canvas';
import { createIndexedDbBackend, createMemoryBackend } from './persistence';
import { docKeyFor, PROJECTS_KEY, readProject, type ProjectMeta } from './projects';
import { appendProjects, collectProject, prepareProjectImport } from './project-bundle';

function meta(id: string, parentId?: string): ProjectMeta {
  return { id, name: id, createdAt: '', updatedAt: '', elementCount: 0, parentId, prefs: { background: 'grid' } };
}
function linked(id: string, ...links: string[]): CanvasDoc {
  const doc = createEmptyDoc(id, id);
  doc.elements = links.map((target, i) => ({
    id: 'node-' + i, type: 'note', x: 200 * i, y: 0, width: 150, height: 90,
    text: '去' + target, rotation: 0, style: {}, meta: { createdAt: '', updatedAt: '' }, z: i, linkProjectId: target,
  }));
  return doc;
}
async function sample() {
  const list = [meta('总图'), meta('菜单', '总图'), meta('配方', '菜单'), meta('独立'), meta('原料', '独立')];
  const backend = createMemoryBackend({
    'doc:总图': linked('总图', '菜单', '原料'),
    'doc:菜单': linked('菜单', '配方'),
    'doc:原料': linked('原料', '总图'),
    'doc:配方': linked('配方'),
    'chat:菜单': { text: '不应分享的消息' },
  });
  const bundle = await collectProject(backend, list, '配方', linked('配方', '原料'));
  return { list, backend, bundle };
}

describe('完整项目 JSON', () => {
  it('从孙画布进入，带上上级、跨项目链接和内存中的改动，环和共享目标只收一次', async () => {
    const { bundle } = await sample();
    expect(bundle.rootId).toBe('总图');
    expect(bundle.projects.map(p => p.meta.id)).toEqual(['总图', '菜单', '原料', '配方']);
    expect(bundle.projects.find(p => p.meta.id === '原料')?.meta.parentId).toBeUndefined();
    expect(bundle.projects.at(-1)?.doc.elements[0]).toMatchObject({ text: '去原料' });
    expect(JSON.stringify(bundle)).not.toContain('不应分享');
  });

  it('每次导入重新分配所有项目 ID，重建目录和链接，保留背景及原有内容', async () => {
    const { bundle, list, backend } = await sample();
    const { copies, root } = prepareProjectImport(JSON.parse(JSON.stringify(bundle)), list);
    const next = await appendProjects(backend, list, copies);
    expect(next).toHaveLength(list.length + 4);
    expect(await backend.read(PROJECTS_KEY)).toEqual(next);
    expect(root.meta.name).toBe('总图 2');
    expect(root.meta.prefs?.background).toBe('grid');
    expect(copies[1]?.meta.parentId).toBe(root.meta.id);
    expect(copies[3]?.meta.parentId).toBe(copies[1]?.meta.id);
    expect((await readProject(backend, root.meta)).doc.elements[0]).toMatchObject({ linkProjectId: copies[1]?.meta.id });
    expect(copies[2]?.doc.elements[0]).toMatchObject({ linkProjectId: root.meta.id });
    expect(copies[3]?.doc.elements[0]).toMatchObject({ linkProjectId: copies[2]?.meta.id });
    expect((await readProject(backend, list[0]!)).doc.elements[0]).toMatchObject({ linkProjectId: '菜单' });
  });

  it('空的子画布也能迁移，缺失的文档及失效链接提示错误', async () => {
    const backend = createMemoryBackend({ 'doc:b': createEmptyDoc() });
    const list = [meta('a'), meta('b', 'a')];
    const bundle = await collectProject(backend, list, 'a', createEmptyDoc());
    expect(prepareProjectImport(bundle, []).copies).toHaveLength(2);
    await expect(collectProject(backend, list, 'a', linked('a', 'gone'))).rejects.toThrow(/失效/);
    await backend.remove('doc:b');
    await expect(collectProject(backend, list, 'a', createEmptyDoc())).rejects.toThrow(/无法读取/);
  });

  it('拒绝重复项目、未知版本、缺失的链接目标和循环目录', async () => {
    const { bundle } = await sample();
    expect(() => prepareProjectImport({ ...bundle, version: 2 }, [])).toThrow(/版本/);
    expect(() => prepareProjectImport({ ...bundle, projects: [...bundle.projects, bundle.projects[0]] }, [])).toThrow(/重复/);
    expect(() => prepareProjectImport({ ...bundle, projects: bundle.projects.slice(0, -1) }, [])).toThrow(/关联/);
    bundle.projects[1]!.meta.parentId = '配方';
    expect(() => prepareProjectImport(bundle, [])).toThrow(/循环/);
  });

  it('IndexedDB 中任意一条写入失败时回滚全部新画布，保留原清单', async () => {
    const { list, bundle } = await sample();
    const backend = createIndexedDbBackend({ factory: new IDBFactory() });
    await backend.write(PROJECTS_KEY, list);
    const { copies } = prepareProjectImport(bundle, list);
    // 用 IndexedDB 无法序列化的数据模拟第二次 put 失败。
    Object.assign(copies[1]!.doc, { invalid: () => undefined });
    await expect(appendProjects(backend, list, copies)).rejects.toThrow(/失败/);
    expect(await backend.read(docKeyFor(copies[0]!.meta.id))).toBeUndefined();
    expect(await backend.read(PROJECTS_KEY)).toEqual(list);
  });
});
