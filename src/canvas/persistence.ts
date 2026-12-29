/* ============================================================================
 * 持久化 —— 把画布存下来，刷新之后还在
 * ============================================================================
 * 分三层，每层都能单独测：
 *
 *   parseDoc(raw)        纯函数：一份来路不明的数据 → CanvasDoc 或 null
 *   DocBackend           「存哪儿」的接口：read / write / remove
 *   saveDoc / loadDoc    把上面两层接起来
 *   attachAutosave       订阅 store，防抖落盘
 *
 * 为什么不让 store 直接调 IndexedDB：store 是纯内存的，单测里跑得飞快。
 * 一旦它开始 await 一个数据库，每个 store 测试都要装个假 IDB，而且「写一半
 * 失败了怎么办」会污染所有写路径。所以存储做成一个可替换的后端，由 UI 层装配。
 *
 * 一条硬规矩：**存储出的任何问题都不许把界面带走。**
 * 打不开、配额满、数据被改坏、隐私模式禁掉 —— 全部回退到兜底文档继续跑。
 * 宁可用户看到示例画布，也不能看到白屏。
 * ========================================================================== */
import {
  CANVAS_SCHEMA_VERSION,
  CONNECTOR_ROUTINGS,
  SHAPE_KINDS,
  createEmptyDoc,
  type CanvasDoc,
  type CanvasElement,
} from '../types/canvas';
import type { CanvasPatch, CanvasStoreApi } from '../types/canvas';

/* -------------------------------------------------------------- 常量 ---- */

export const DB_NAME = 'ai-canvas';
export const DB_VERSION = 1;
export const STORE_NAME = 'canvas';
/** 整个文档就一条记录。多画布是以后的事，现在别提前设计。 */
export const CANVAS_DOC_KEY = 'doc:current';

/**
 * 操作日志单独存一个 key。**它和文档不是一回事**：文档是「现在长什么样」，
 * 日志是「怎么变成这样的」。只存文档的话，刷新一次「总结改动历史」就什么都说不出来
 * —— 而那张画布明明是被一点点改出来的。
 */
export const CANVAS_LOG_KEY = 'log:current';
/** 改动停下多久才落盘。太短会在拖拽时疯狂写，太长又怕用户直接关标签页。 */
export const DEFAULT_AUTOSAVE_DELAY = 300;

const ELEMENT_TYPES = new Set(['text', 'shape', 'note', 'connector']);
const SHAPES = new Set<string>(SHAPE_KINDS);
const ROUTINGS: ReadonlySet<string> = new Set(CONNECTOR_ROUTINGS);

/* ------------------------------------------------------------ 小工具 ---- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clone<T>(value: T): T {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/* ---------------------------------------------------------- parseDoc ---- */

/**
 * 把「存下来的那坨东西」变成 `CanvasDoc`。
 *
 * 为什么要有这一步：localStorage / IndexedDB 里的东西是用户可以手改的，
 * 也是上一个版本的程序写进去的。直接 `as CanvasDoc` 用会让一个 `elements: "nope"`
 * 在渲染层炸成白屏 —— 而且报错位置离真正的原因十万八千里。
 *
 * 判定从严：版本号、元素类型、数值有限性、id 不重复，有一个不对就整体回退。
 * **唯独 viewport 是从宽的** —— 它坏了不该牵连整张画布，补个默认的就行。
 */
export function parseDoc(raw: unknown): CanvasDoc | null {
  if (!isRecord(raw)) return null;
  if (raw['schemaVersion'] !== CANVAS_SCHEMA_VERSION) return null;
  if (typeof raw['id'] !== 'string' || raw['id'] === '') return null;
  if (!Array.isArray(raw['elements'])) return null;

  const elements: CanvasElement[] = [];
  const seen = new Set<string>();
  for (const item of raw['elements']) {
    const el = parseElement(item);
    if (el === null) return null;
    if (seen.has(el.id)) return null; // 两个元素同 id，store 的索引会打架
    seen.add(el.id);
    elements.push(el);
  }

  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id: raw['id'],
    ...(typeof raw['initialDiagramTheme'] === 'string' ? { initialDiagramTheme: raw['initialDiagramTheme'] } : {}),
    title: typeof raw['title'] === 'string' ? raw['title'] : '未命名画布',
    elements,
    viewport: parseViewport(raw['viewport']),
    updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'] : new Date(0).toISOString(),
  };
}

function parseViewport(raw: unknown): CanvasDoc['viewport'] {
  if (!isRecord(raw)) return { x: 0, y: 0, zoom: 1 };
  const { x, y, zoom } = raw;
  // zoom 是 0 或负数的话整块画布会缩成一条线、看上去像「画布空了」。
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(zoom) || zoom <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  return { x, y, zoom };
}

function parseElement(raw: unknown): CanvasElement | null {
  if (!isRecord(raw)) return null;
  const { id, type, z, style, meta } = raw;
  if (typeof id !== 'string' || id === '') return null;
  if (typeof type !== 'string' || !ELEMENT_TYPES.has(type)) return null;
  if (!isFiniteNumber(z)) return null;
  if (!isRecord(style) || !isRecord(meta)) return null;

  if (type === 'connector') {
    if (!isRecord(raw['from']) || !isRecord(raw['to'])) return null;
    if (typeof raw['label'] !== 'string') return null;
    const routing = raw['routing'];
    if (typeof routing !== 'string' || !ROUTINGS.has(routing)) return null;
    return clone(raw) as unknown as CanvasElement;
  }

  for (const field of ['x', 'y', 'width', 'height', 'rotation'] as const) {
    if (!isFiniteNumber(raw[field])) return null;
  }
  if (typeof raw['text'] !== 'string') return null;
  if (type === 'shape') {
    const shape = raw['shape'];
    if (typeof shape !== 'string' || !SHAPES.has(shape)) return null;
  }
  return clone(raw) as unknown as CanvasElement;
}

/* -------------------------------------------------------- 后端接口 ---- */

/** 「存哪儿」。只有三个方法 —— 任何键值存储都能当后端。 */
export interface DocBackend {
  read(key: string): Promise<unknown>;
  write(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  /** 多条记录一起提交，避免导入项目时只写进半份。 */
  writeBatch?(entries: readonly [string, unknown][]): Promise<void>;
  volatile?: boolean;
}

/** 内存后端：测试用，也是 IndexedDB 完全不可用时的兜底（至少当前会话内不丢）。 */
export function createMemoryBackend(initial: Record<string, unknown> = {}): DocBackend {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    read: (key) => Promise.resolve(map.get(key)),
    write: (key, value) => {
      map.set(key, value);
      return Promise.resolve();
    },
    remove: (key) => {
      map.delete(key);
      return Promise.resolve();
    },
  };
}

export interface IndexedDbOptions {
  /** 传一个自己的 IDBFactory：测试里每个用例一个干净的库。 */
  factory?: IDBFactory;
  name?: string;
  version?: number;
  storeName?: string;
}

/**
 * IndexedDB 后端。
 *
 * 两个容易踩的地方：
 * 1. **要等 `tx.oncomplete`，不能等 `request.onsuccess`。** 后者只说明请求被受理了，
 *    这时关掉标签页数据可能还没真正落盘。
 * 2. **打不开的 promise 不能一直缓存。** 用户在隐私模式里第一次打开会失败，
 *    但退出隐私模式后应该还能用，所以失败就清掉缓存，让他下次还能试。
 */
export function createIndexedDbBackend(options: IndexedDbOptions = {}): DocBackend {
  const factory = options.factory ?? (typeof indexedDB === 'undefined' ? undefined : indexedDB);
  const name = options.name ?? DB_NAME;
  const version = options.version ?? DB_VERSION;
  const storeName = options.storeName ?? STORE_NAME;

  let opening: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (opening !== null) return opening;
    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      if (factory === undefined) {
        reject(new Error('这个环境没有 IndexedDB（隐私模式或者太老的浏览器）'));
        return;
      }
      const request = factory.open(name, version);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('打不开 IndexedDB'));
      request.onblocked = () => reject(new Error('IndexedDB 被另一个标签页占着，关掉别的标签页再试'));
    });
    opening = promise;
    void promise.catch(() => {
      opening = null;
    });
    return promise;
  }

  async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await open();
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        tx = db.transaction(storeName, mode);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      let result: T;
      const request = act(tx.objectStore(storeName));
      request.onsuccess = () => {
        result = request.result;
      };
      request.onerror = () => reject(request.error ?? new Error('IndexedDB 读写失败'));
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 事务失败'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 事务被中断'));
    });
  }

  return {
    read: (key) => run('readonly', (store) => store.get(key) as IDBRequest<unknown>),
    write: (key, value) =>
      run('readwrite', (store) => store.put(value, key) as IDBRequest<IDBValidKey>).then(() => undefined),
    remove: (key) => run('readwrite', (store) => store.delete(key) as IDBRequest<undefined>).then(() => undefined),
    async writeBatch(entries) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('本地写入被中断'));
        try {
          const store = tx.objectStore(storeName);
          for (const [key, value] of entries) store.put(value, key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    },
  };
}

/* ------------------------------------------------------ 存 / 读 / 删 ---- */

export interface LoadResult {
  doc: CanvasDoc;
  /** `stored` = 用的是存下来的；`fallback` = 用了兜底的，`reason` 说明为什么。 */
  source: 'stored' | 'fallback';
  reason?: string;
}

/**
 * 仅在事务完成后报告成功。调用方可以一起提交同一版本的操作日志。
 */
export async function saveDoc(
  backend: DocBackend,
  doc: CanvasDoc,
  key: string = CANVAS_DOC_KEY,
  log?: { key: string; entries: readonly CanvasPatch[] },
): Promise<boolean> {
  if (backend.volatile) return false;
  try {
    const clean = parseDoc(doc);
    if (clean === null) return false;
    const records: [string, unknown][] = [[key, clean]];
    if (log) records.push([log.key, parseLog(log.entries) ?? []]);
    if (backend.writeBatch && records.length > 1) await backend.writeBatch(records);
    else await Promise.all(records.map(([k, value]) => backend.write(k, value)));
    return true;
  } catch {
    return false;
  }
}

/** 读一份。读不到、读坏了、版本不认识 —— 一律回退到 `fallback` 并说明原因。 */
export async function loadDoc(
  backend: DocBackend,
  fallback: CanvasDoc,
  key: string = CANVAS_DOC_KEY,
): Promise<LoadResult> {
  let raw: unknown;
  try {
    raw = await backend.read(key);
  } catch (error) {
    return { doc: clone(fallback), source: 'fallback', reason: messageOf(error) };
  }

  if (raw === undefined || raw === null) {
    return { doc: clone(fallback), source: 'fallback', reason: '还没有存过这张画布' };
  }

  const parsed = parseDoc(raw);
  if (parsed === null) {
    return { doc: clone(fallback), source: 'fallback', reason: '存下来的数据格式不认识或者已经损坏' };
  }

  return { doc: parsed, source: 'stored' };
}

/** 忘掉存下来的那份（下次打开就是兜底文档）。同样不抛异常。 */
export async function clearDoc(backend: DocBackend, key: string = CANVAS_DOC_KEY): Promise<void> {
  try {
    await backend.remove(key);
  } catch {
    /* 删不掉没什么后果：下次 saveDoc 会覆盖它 */
  }
  try {
    await backend.remove(CANVAS_LOG_KEY);
  } catch {
    /* 同上 */
  }
}

/* ---------------------------------------------------------- 操作日志 ---- */

function parsePatch(raw: unknown): CanvasPatch | null {
  if (!isRecord(raw)) return null;
  if (typeof raw['id'] !== 'string' || raw['id'] === '') return null;
  if (!Array.isArray(raw['ops'])) return null;
  if (typeof raw['summary'] !== 'string') return null;
  if (typeof raw['createdAt'] !== 'string') return null;
  if (typeof raw['source'] !== 'string') return null;
  return clone(raw as unknown as CanvasPatch);
}

/**
 * 校验一份存下来的操作日志。
 *
 * **和 `parseDoc` 的失败策略相反**：文档坏一条就整份不要（宁可回退到示例，
 * 也不能把半张画布画出来）；日志是履历，**坏掉一条只丢那一条** ——
 * 因为有人手改过存储，就让用户看见的整段历史凭空消失，那是更糟的结果。
 */
export function parseLog(raw: unknown): CanvasPatch[] | null {
  if (!Array.isArray(raw)) return null;
  const patches: CanvasPatch[] = [];
  for (const item of raw) {
    const parsed = parsePatch(item);
    if (parsed !== null) patches.push(parsed);
  }
  return patches;
}

/** 存一份操作日志。和 `saveDoc` 一样不抛异常。 */
export async function saveLog(
  backend: DocBackend,
  patches: readonly CanvasPatch[],
  key: string = CANVAS_LOG_KEY,
): Promise<void> {
  const clean = parseLog(patches);
  if (clean === null) return;
  try {
    await backend.write(key, clean);
  } catch {
    /* 同上：存不下就算了，日志还在内存里 */
  }
}

/** 读操作日志。读不到、读坏了 —— 一律给空数组，不报错也不影响画布。 */
export async function loadLog(backend: DocBackend, key: string = CANVAS_LOG_KEY): Promise<CanvasPatch[]> {
  let raw: unknown;
  try {
    raw = await backend.read(key);
  } catch {
    return [];
  }
  return parseLog(raw) ?? [];
}

/* ---------------------------------------------------------- 自动保存 ---- */

export interface AutosaveOptions {
  delay?: number;
  onStatus?: (status: SaveStatus) => void;
  /**
   * 存到哪个 key。默认还是 `doc:current`（老的单画布行为），
   * 多项目之后由 App 传 `doc:<项目 id>` —— 切项目时这个 effect 会重建，
   * 旧的 stop() 会把挂着的改动补进**旧项目**的 key（闭包里带着的）。
   */
  docKey?: string;
  logKey?: string;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
export interface AutosaveHandle {
  (): void;
  flush(force?: boolean): Promise<boolean>;
}

/**
 * 合并同一轮事件内的编辑，视口移动额外防抖。只保存文档，选择和操作者变更不写库。
 * 直接调用返回值停止订阅，调用其 flush() 则等待当前版本提交，失败后可以重试。
 */
export function attachAutosave(
  store: CanvasStoreApi,
  backend: DocBackend,
  options: AutosaveOptions = {},
): AutosaveHandle {
  const delay = Math.max(0, options.delay ?? DEFAULT_AUTOSAVE_DELAY);
  const docKey = options.docKey ?? CANVAS_DOC_KEY;
  const logKey = options.logKey ?? CANVAS_LOG_KEY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastDoc = store.getDoc();
  // 日志只比最后一条的 id：id 是自增的，最后一条没变就说明整段没变。
  // 比长度不够 —— 日志有上限，写满之后长度就定住了。
  let lastLogId = store.getLog()[store.getLog().length - 1]?.id;

  let revision = 0;
  let contentPending = false;
  let dirty = false;
  let stopped = false;
  let pending: Promise<boolean> | undefined;

  function flush(force = false): Promise<boolean> {
    if (pending && timer === undefined) return pending;
    if (!dirty && !force) return Promise.resolve(true);
    clearTimeout(timer);
    timer = undefined;
    const current = revision;
    const doc = lastDoc;
    contentPending = false;
    dirty = true;
    if (!stopped) options.onStatus?.('saving');
    // 日志在**落盘时**才比对，不在收到通知时比对：store 是先改文档、
    // 通知出去、再记日志，所以在监听器里读到的日志比文档慢一拍。
    const entries = store.getLog();
    const logId = entries[entries.length - 1]?.id;
    // 先捕获文档和日志，再串行写入。排队期间可能已切换到另一个项目。
    const write = () => saveDoc(backend, doc, docKey,
      force || logId !== lastLogId ? { key: logKey, entries } : undefined);
    const result = (pending ? pending.then(write) : write()).then(ok => {
      if (pending === result) pending = undefined;
      if (ok) lastLogId = logId;
      if (revision === current) {
        dirty = !ok;
        if (!stopped) options.onStatus?.(ok ? 'saved' : 'error');
      }
      return ok;
    });
    pending = result;
    return result;
  }

  const unsubscribe = store.subscribe(() => {
    const current = store.getDoc();
    // 只看文档的引用：选中态、视口、操作者变化时文档对象没换，不该触发落盘。
    // 日志一定伴随一次文档变化（appendLog 紧跟在 setDoc 后面），所以不用单独判。
    if (current === lastDoc) return;
    contentPending ||= current.elements !== lastDoc.elements || current.title !== lastDoc.title
      || current.initialDiagramTheme !== lastDoc.initialDiagramTheme;
    lastDoc = current;
    revision++;
    dirty = true;
    options.onStatus?.('saving');
    if (timer !== undefined) clearTimeout(timer);
    // 已提交的文字和元素尽快写入。平移、缩放仍防抖；显式 delay 供调用者覆盖。
    timer = setTimeout(() => void flush(), contentPending && options.delay === undefined ? 0 : delay);
  });

  function stop(): void {
    stopped = true;
    unsubscribe();
    if (timer !== undefined) void flush();
  }
  return Object.assign(stop, { flush });
}

/* ------------------------------------------------------------ 装配 ---- */

/** 浏览器里能开 IndexedDB 就开，开不了退回内存 —— 至少当前这一会话不丢。 */
export function createDefaultBackend(): DocBackend {
  if (typeof indexedDB === 'undefined') return { ...createMemoryBackend(), volatile: true };
  return createIndexedDbBackend();
}

/** 兜底文档：新用户第一次打开看到的东西。 */
export function fallbackDoc(): CanvasDoc {
  return createEmptyDoc('doc-1', '未命名画布');
}
