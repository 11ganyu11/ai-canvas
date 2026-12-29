import type { CanvasDoc } from '../types/canvas';
import { GUIDE_ID, GUIDE_LAYOUT } from './guide-layout';
import { parseDoc, type DocBackend } from './persistence';
import {
  ancestorIdsOf, docKeyFor, makeProjectId, parseProjects, PROJECTS_KEY, readProject,
  uniqueProjectName, type ProjectMeta,
} from './projects';

export const PROJECT_FORMAT = 'modian-project';
interface ProjectEntry { meta: ProjectMeta; doc: CanvasDoc }
export interface ProjectBundle {
  format: typeof PROJECT_FORMAT;
  version: 1;
  rootId: string;
  projects: ProjectEntry[];
}

/** 目录与节点链接是两种关系。遍历两者，单独处理交叉链接和环，排除无关项目。 */
export async function collectProject(
  backend: DocBackend, list: readonly ProjectMeta[], currentId: string, currentDoc: CanvasDoc,
): Promise<ProjectBundle> {
  const rootId = ancestorIdsOf(list, currentId).at(-1) ?? currentId;
  const byId = new Map(list.map(meta => [meta.id, meta]));
  const children = new Map<string, string[]>();
  for (const { parentId, id } of list) {
    if (!parentId) continue;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId)!.push(id);
  }
  const projects: ProjectEntry[] = [];
  const queue = new Set([rootId]);
  for (const id of queue) {
    const meta = byId.get(id);
    if (!meta) throw new Error('存在已失效的画布链接，请重新关联或解除后再导出完整项目。');
    const loaded = id === currentId ? { source: 'stored', doc: currentDoc } : await readProject(backend, meta);
    const doc = parseDoc(loaded.doc);
    if (loaded.source !== 'stored' || !doc) throw new Error('无法读取画布「' + meta.name + '」，已取消导出。');
    projects.push({ meta: { ...meta, elementCount: doc.elements.length }, doc });
    for (const child of children.get(id) ?? []) queue.add(child);
    for (const el of doc.elements) if (el.type !== 'connector' && el.linkProjectId) queue.add(el.linkProjectId);
  }
  // 关联到另一个目录中的画布时，不自动带上它的父目录和兄弟画布。
  for (const { meta } of projects) {
    if (meta.id === rootId || (meta.parentId && !queue.has(meta.parentId))) delete meta.parentId;
  }
  return { format: PROJECT_FORMAT, version: 1, rootId, projects };
}

/** 先校验整包，再分配项目 ID。单个文档内的元素 ID 和连线端点保持配对。 */
export function prepareProjectImport(raw: unknown, existing: readonly ProjectMeta[]) {
  const bundle = raw as Partial<ProjectBundle> | null;
  if (bundle?.format !== PROJECT_FORMAT || bundle.version !== 1 || !Array.isArray(bundle.projects)
      || !bundle.projects.length || typeof bundle.rootId !== 'string') {
    throw new Error('无法识别项目文件，请检查格式和版本。');
  }
  const entries = new Map<string, ProjectEntry>();
  for (const item of bundle.projects) {
    const meta = parseProjects([item?.meta])?.[0];
    const doc = parseDoc(item?.doc);
    if (!meta || !doc || entries.has(meta.id) || meta.parentId !== item.meta.parentId) {
      throw new Error('项目中存在损坏或重复的画布。');
    }
    entries.set(meta.id, { meta, doc });
  }
  const root = entries.get(bundle.rootId);
  if (!root || root.meta.parentId) throw new Error('项目缺少有效的根画布。');

  const ids = new Map<string, string>();
  const taken = new Set(existing.map(p => p.id));
  const checked = new Set<string>();
  for (const id of entries.keys()) {
    const path = new Set<string>();
    let node: string | undefined = id;
    while (node && !checked.has(node)) {
      if (!entries.has(node) || path.has(node)) throw new Error('项目的父子目录关系不完整或存在循环。');
      path.add(node);
      node = entries.get(node)!.meta.parentId;
    }
    for (const seen of path) checked.add(seen);
    let next = makeProjectId();
    while (taken.has(next)) next += '-copy';
    taken.add(next);
    ids.set(id, next);
  }
  const now = new Date().toISOString();
  const names = existing.map(p => p.name);
  const copies = [...entries.values()].map(({ meta, doc }): ProjectEntry => {
    const id = ids.get(meta.id)!;
    const name = uniqueProjectName(names, meta.name);
    names.push(name);
    const elements = doc.elements.map(el => {
      if (el.type === 'connector' || el.linkProjectId === undefined) return el;
      const target = ids.get(el.linkProjectId);
      if (!target) throw new Error('「' + meta.name + '」包含项目文件中不存在的关联画布。');
      return { ...el, linkProjectId: target };
    });
    const guide = doc.id === GUIDE_ID && meta.guide !== undefined;
    return {
      meta: {
        id, name, createdAt: now, updatedAt: now, elementCount: elements.length,
        ...(meta.parentId ? { parentId: ids.get(meta.parentId) } : {}),
        ...(meta.prefs ? { prefs: meta.prefs } : {}),
        ...(guide ? { guide: meta.guide, guideLayout: GUIDE_LAYOUT } : {}),
      },
      doc: { ...doc, id: guide ? GUIDE_ID : 'doc-' + id, title: name, elements },
    };
  });
  return { copies, root: copies.find(item => item.meta.id === ids.get(bundle.rootId!))! };
}

/** 只发布新项目。浏览器中把所有文档和清单放进同一个 IndexedDB 事务。 */
export async function appendProjects(
  backend: DocBackend, existing: readonly ProjectMeta[], copies: readonly ProjectEntry[],
): Promise<ProjectMeta[]> {
  const list = [...copies.map(c => c.meta), ...existing];
  const records: [string, unknown][] = copies.map(({ meta, doc }) => [docKeyFor(meta.id), doc]);
  if (new Set(list.map(meta => meta.id)).size !== list.length) throw new Error('画布编号冲突，请重试。');
  try {
    if (backend.volatile) throw new Error();
    if (backend.writeBatch) {
      await backend.writeBatch([...records, [PROJECTS_KEY, list]]);
    } else {
      const written: string[] = [];
      try {
        for (const [key, doc] of records) {
          await backend.write(key, doc);
          written.push(key);
        }
        await backend.write(PROJECTS_KEY, list);
      } catch (error) {
        await Promise.allSettled(written.map(key => backend.remove(key)));
        throw error;
      }
    }
  } catch {
    throw new Error('保存新画布失败，请检查本地存储空间后重试。');
  }
  return list;
}
