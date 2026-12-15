/* ============================================================================
 * 多项目 —— 「新建一个画布」这件事
 * ============================================================================
 * 一个项目 = 一份文档 + 一份操作日志，存在两个 key 里：
 *
 *   doc:<项目 id>    画布本身
 *   log:<项目 id>    这张画布的操作履历
 *   projects:index   项目清单（名字、创建时间、最后改动、元素数）
 *
 * 为什么清单单独存一条：列表要知道「有哪些项目、各叫什么」，要是每个项目
 * 各存一条元数据，进页面就得把它全读一遍才知道该列什么。一条记录的写入量
 * 才几百字节，代价是零。
 *
 * 为什么 id 不用序号：删掉「项目 1」之后再建一个又成了「项目 1」，
 * 而它的 key 还是 `doc:1` —— 刚删掉的图会被新画布继承。id 必须是不重复的。
 *
 * 一条硬规矩：**这里任何一步失败都不许把界面带走。** 读不到清单就当没有，
 * 顶多回到「一个默认项目」；这和 `persistence.ts` 是同一套态度。
 * ========================================================================== */
import { createEmptyDoc, type CanvasDoc, type CanvasPatch } from '../types/canvas';
import { loadDoc, loadLog, saveDoc, saveLog, type DocBackend } from './persistence';

/* -------------------------------------------------------------- 常量 ---- */

export const PROJECTS_KEY = 'projects:index';
/** 上次打开的是哪个项目。放 localStorage：它是一台机器的偏好，不是画布数据。 */
export const CURRENT_PROJECT_KEY = 'ai-canvas.project.current';
export const DEFAULT_PROJECT_NAME = '未命名项目';
/** 列表里一条记录的字段。别往这儿加 `thumbnail` —— 缩略图能现算，存下来只会过期。 */
export interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  /** 最后一次改动的时间。列表按它倒序 —— 最近画的在最上面。 */
  updatedAt: string;
  /** 只用来在列表里显示「12 个元素」，不参与任何判断。 */
  elementCount: number;
}

/* -------------------------------------------------------------- 钥匙 ---- */

export function docKeyFor(id: string): string {
  return `doc:${id}`;
}

export function logKeyFor(id: string): string {
  return `log:${id}`;
}

/** 项目 id：时间 + 随机尾巴。不用序号，见文件头。 */
export function makeProjectId(now: number = Date.now(), random: () => number = Math.random): string {
  const stamp = Math.max(0, Math.floor(now)).toString(36);
  const tail = Math.floor(random() * 36 ** 4)
    .toString(36)
    .padStart(4, '0');
  return `p-${stamp}-${tail}`;
}

/** 「未命名项目」「未命名项目 2」「未命名项目 3」—— 撞名了才往后数。 */
export function uniqueProjectName(
  names: readonly string[],
  base: string = DEFAULT_PROJECT_NAME,
): string {
  const taken = new Set(names);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/* ------------------------------------------------------------ 清单操作 ---- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toMeta(raw: unknown): ProjectMeta | null {
  if (!isRecord(raw)) return null;
  const id = raw['id'];
  const name = raw['name'];
  const createdAt = raw['createdAt'];
  const updatedAt = raw['updatedAt'];
  const elementCount = raw['elementCount'];
  if (typeof id !== 'string' || id === '') return null;
  if (typeof name !== 'string' || name.trim() === '') return null;
  if (typeof createdAt !== 'string') return null;
  if (typeof updatedAt !== 'string') return null;
  return {
    id,
    name,
    createdAt,
    updatedAt,
    // 老版本没有这个字段：当 0 就行，它只影响列表里显示的数字。
    elementCount: typeof elementCount === 'number' && Number.isFinite(elementCount) ? elementCount : 0,
  };
}

/**
 * 校验存下来的清单。
 *
 * 和文档的失败策略一致：**条目坏一条只丢那一条**（丢的是「那一行的名字」，
 * 不是画布本身 —— 画布还在 `doc:<id>` 里，最坏情况是这个项目从列表里消失）。
 * 整份读不出来才当没有清单，回退到一个默认项目。
 */
export function parseProjects(raw: unknown): ProjectMeta[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const list: ProjectMeta[] = [];
  for (const item of raw) {
    const meta = toMeta(item);
    if (meta === null || seen.has(meta.id)) continue;
    seen.add(meta.id);
    list.push(meta);
  }
  return list.length === 0 ? null : list;
}

export function renameInList(list: readonly ProjectMeta[], id: string, name: string): ProjectMeta[] {
  const clean = name.trim();
  if (clean === '') return [...list];
  return list.map((meta) => (meta.id === id ? { ...meta, name: clean } : meta));
}

export function removeFromList(list: readonly ProjectMeta[], id: string): ProjectMeta[] {
  return list.filter((meta) => meta.id !== id);
}

export function touchInList(
  list: readonly ProjectMeta[],
  id: string,
  patch: { elementCount?: number; at?: string },
): ProjectMeta[] {
  return list.map((meta) =>
    meta.id === id
      ? {
          ...meta,
          elementCount: patch.elementCount ?? meta.elementCount,
          updatedAt: patch.at ?? new Date().toISOString(),
        }
      : meta,
  );
}

/** 列表里的顺序：最近改过的在最上面。时间坏了就沉底，别把它排到第一名。 */
export function sortForDisplay(list: readonly ProjectMeta[]): ProjectMeta[] {
  return [...list].sort((a, b) => {
    const ta = Date.parse(a.updatedAt);
    const tb = Date.parse(b.updatedAt);
    if (!Number.isFinite(ta) && !Number.isFinite(tb)) return 0;
    if (!Number.isFinite(ta)) return 1;
    if (!Number.isFinite(tb)) return -1;
    return tb - ta;
  });
}

/* ---------------------------------------------------------- 当前项目 id ---- */

export function loadCurrentProjectId(storage?: Pick<Storage, 'getItem'>): string | null {
  try {
    const area = storage ?? globalThis.localStorage;
    const value = area.getItem(CURRENT_PROJECT_KEY);
    return typeof value === 'string' && value !== '' ? value : null;
  } catch {
    return null;
  }
}

export function saveCurrentProjectId(id: string, storage?: Pick<Storage, 'setItem'>): void {
  try {
    const area = storage ?? globalThis.localStorage;
    area.setItem(CURRENT_PROJECT_KEY, id);
  } catch {
    /* 存不下就下次回到第一个项目，不影响这次的使用 */
  }
}

/* ---------------------------------------------------------------- 读写 ---- */

export interface ProjectState {
  projects: ProjectMeta[];
  currentId: string;
  doc: CanvasDoc;
  log: CanvasPatch[];
  /** `stored` = 接着上次的；`fallback` = 用了兜底文档（并说明为什么）。 */
  source: 'stored' | 'fallback';
  reason?: string;
}

export async function readProject(
  backend: DocBackend,
  meta: ProjectMeta,
): Promise<{ doc: CanvasDoc; log: CanvasPatch[]; source: 'stored' | 'fallback'; reason?: string }> {
  // 项目还在清单里、但它的 doc 被删掉了（手改过存储、或者别的标签页删了项目）：
  // 给一张空画布，**不要**给它示例画布 —— 那会让人以为别人的图跑到自己项目里了。
  const result = await loadDoc(backend, createEmptyDoc(`doc-${meta.id}`, meta.name), docKeyFor(meta.id));
  const log = await loadLog(backend, logKeyFor(meta.id));
  return { doc: result.doc, log, source: result.source, reason: result.reason };
}

export async function writeProject(
  backend: DocBackend,
  id: string,
  doc: CanvasDoc,
  log: readonly CanvasPatch[],
): Promise<void> {
  await saveDoc(backend, doc, docKeyFor(id));
  await saveLog(backend, log, logKeyFor(id));
}

export async function writeIndex(
  backend: DocBackend,
  projects: readonly ProjectMeta[],
  currentId: string,
): Promise<void> {
  try {
    await backend.write(PROJECTS_KEY, [...projects]);
  } catch {
    /* 清单写不下：这次会话照常用，下次打开会退回默认项目 */
  }
  saveCurrentProjectId(currentId);
}

/**
 * 同步非当前项目的落盘文档标题，保证改名后切过去导出文件名也是最新名称。
 * 读不到或写入失败时静默返回，绝不打断改名流程。
 */
export async function renameProjectDocTitle(
  backend: DocBackend,
  id: string,
  name: string,
): Promise<void> {
  const clean = name.trim();
  if (clean === '') return;
  try {
    const key = docKeyFor(id);
    const loaded = await loadDoc(backend, createEmptyDoc(`doc-${id}`, clean), key);
    if (loaded.source !== 'stored' || loaded.doc.title === clean) return;
    await saveDoc(backend, { ...loaded.doc, title: clean }, key);
  } catch {
    /* 写盘失败不影响清单改名，下次打开时会再按清单名兜底对齐 */
  }
}

/**
 * 启动时把「项目清单 + 当前项目 + 这份文档」一起读出来。
 *
 * 迁移：老版本只有一条 `doc:current`。第一次跑新版时把它变成一个项目
 * （名字取文档 title），并把内容复制到 `doc:<新 id>` —— 复制而不是改名，
 * 老 key 留着当备份，万一新版有 bug 用户还能从旧 key 里把图找回来。
 */
export async function loadProjectState(
  backend: DocBackend,
  fallbackDoc: CanvasDoc,
  fallbackLog: readonly CanvasPatch[] = [],
  now: string = new Date().toISOString(),
): Promise<ProjectState> {
  let raw: unknown;
  try {
    raw = await backend.read(PROJECTS_KEY);
  } catch {
    raw = undefined;
  }
  const parsed = parseProjects(raw);

  if (parsed === null) {
    // 没有清单：把老的那一份「搬」成第一个项目。
    const legacy = await loadDoc(backend, fallbackDoc);
    const legacyLog = fallbackLog.length > 0 ? [...fallbackLog] : await loadLog(backend);
    const id = makeProjectId();
    const title = typeof legacy.doc.title === 'string' ? legacy.doc.title.trim() : '';
    const meta: ProjectMeta = {
      id,
      name: title === '' ? DEFAULT_PROJECT_NAME : title,
      createdAt: now,
      updatedAt: now,
      elementCount: legacy.doc.elements.length,
    };
    await writeProject(backend, id, legacy.doc, legacyLog);
    await writeIndex(backend, [meta], id);
    return {
      projects: [meta],
      currentId: id,
      doc: legacy.doc,
      log: legacyLog,
      source: legacy.source,
      reason: legacy.reason,
    };
  }

  const wanted = loadCurrentProjectId();
  const meta = parsed.find((item) => item.id === wanted) ?? parsed[0]!;
  const current = await readProject(backend, meta);
  return {
    projects: parsed,
    currentId: meta.id,
    doc: current.doc,
    log: current.log,
    source: current.source,
    reason: current.reason,
  };
}