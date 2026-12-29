import {
  isConnector,
  type CanvasDoc,
  type CanvasElement,
  type CanvasPatch,
  type CanvasStoreApi,
  type ConnectorEndpoint,
} from '../types/canvas';
import { parseDoc } from '../canvas/persistence';
import { exportFileName, toJson, toSvg } from '../canvas/export';
import type { ProjectBundle } from '../canvas/project-bundle';

/**
 * 到处捡文件那点事集中放这儿：导出 PNG / SVG / JSON、导入 JSON。
 *
 * 为什么单独一层：这些函数要碰 DOM（`Blob`、`<a download>`、`Image`、`canvas`），
 * 放进 `canvas/` 会把纯逻辑和浏览器 API 混在一起；放进 `App.tsx` 又会让
 * 那个文件继续膨胀。**换行、转义、算尺寸这些能测的东西都在 `canvas/export.ts`。**
 */

export function downloadBlob(name: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // 立刻 revoke 会让某些浏览器还没开始下载就失效，挪到下一帧。
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportSvg(doc: CanvasDoc): void {
  const { svg } = toSvg(doc);
  downloadBlob(exportFileName(doc.title, 'svg'), new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
}

export function exportJson(doc: CanvasDoc): void {
  downloadBlob(exportFileName(doc.title, 'json'), new Blob([toJson(doc)], { type: 'application/json;charset=utf-8' }));
}

export function exportProject(bundle: ProjectBundle): void {
  const title = bundle.projects.find(p => p.meta.id === bundle.rootId)!.meta.name;
  downloadBlob(exportFileName(title + '-完整项目', 'json'),
    new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' }));
}

/** 导出的 PNG 边长上限 —— 2 倍图已经够清楚，再大浏览器会画不动。 */
export const PNG_SCALE = 2;
const MAX_PNG_SIDE = 6000;

/**
 * 把画布渲染成高清 PNG Blob（2 倍清晰度），供「导出 PNG」与「复制高清图片到剪贴板」共用。
 */
export async function renderPngBlob(doc: CanvasDoc): Promise<Blob> {
  const { svg, width, height } = toSvg(doc);
  const scale = Math.min(PNG_SCALE, MAX_PNG_SIDE / Math.max(width, height));
  const image = new Image();
  image.width = width;
  image.height = height;

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('导出的图没能加载'));
    // SVG 里可能有中文，用 data URL 前要 encodeURIComponent，否则 Safari 会白屏。
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (context === null) throw new Error('这个浏览器不支持 canvas，导不了 PNG');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob((value) => resolve(value), 'image/png'));
  if (blob === null) throw new Error('生成 PNG 失败');
  return blob;
}

/**
 * 导出 PNG：先把画布渲染成 SVG，再画到 canvas 上转成位图。
 * 直接用 `canvas.toBlob()` 才能拿到文件，`toDataURL()` 在几兆的画布上会卡顿。
 */
export async function exportPng(doc: CanvasDoc): Promise<void> {
  const blob = await renderPngBlob(doc);
  downloadBlob(exportFileName(doc.title, 'png'), blob);
}

/** 剪贴板宿主接口：抽象出来便于纯 Node 单测覆盖复制成功与降级报错。 */
export interface ClipboardImageHost {
  write: (items: unknown[]) => Promise<void>;
  makeItem: (mime: string, blobOrPromise: Blob | Promise<Blob>) => unknown;
  render?: (doc: CanvasDoc) => Promise<Blob>;
}

/**
 * 一键复制高清 PNG 到系统剪贴板（支持直接 Ctrl+V 贴到飞书/微信/文档/PPT）。
 * 优先在点击手势同步栈内把 Promise<Blob> 交给 ClipboardItem，避免 Safari/Chrome 因异步渲染超时拒权。
 */
export async function copyPngToClipboard(doc: CanvasDoc, host?: ClipboardImageHost): Promise<void> {
  const render = host?.render ?? renderPngBlob;
  let write: ClipboardImageHost['write'];
  let makeItem: ClipboardImageHost['makeItem'];

  if (host !== undefined) {
    write = host.write;
    makeItem = host.makeItem;
  } else {
    const clip = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    const ItemCtor = typeof ClipboardItem !== 'undefined' ? ClipboardItem : undefined;
    if (clip === undefined || typeof clip.write !== 'function' || ItemCtor === undefined) {
      throw new Error('当前浏览器或非 HTTPS 环境不支持直接复制图片，请改用「导出 PNG」');
    }
    write = (items) => clip.write(items as ClipboardItem[]);
    makeItem = (mime, payload) => new ItemCtor({ [mime]: payload });
  }

  const blobPromise = render(doc);
  try {
    await write([makeItem('image/png', blobPromise)]);
  } catch {
    // 部分旧版 Chromium 不接受 ClipboardItem 传 Promise，回落为先拿到 Blob 再写一次。
    const blob = await blobPromise;
    await write([makeItem('image/png', blob)]);
  }
}

/** 读一个本地 JSON 文件，返回文本。用户取消时 resolve(null)。 */
/**
 * 系统文件对话框。
 *
 * `host` 只是为了能测：node 里没有 document，而「点取消之后 promise 会不会
 * 永远挂着」这类问题恰恰只能靠假 document 验（真机上人的手是**不确定**的）。
 */
export interface FileDialogHost {
  createElement(tag: 'input'): HTMLInputElement;
  body: { appendChild(node: HTMLInputElement): void };
}

export function pickJsonFile(host: FileDialogHost = document as unknown as FileDialogHost): Promise<string | null> {
  return new Promise((resolve) => {
    const input = host.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.style.display = 'none';
    host.body.appendChild(input);
    const cleanup = (): void => input.remove();
    // 用户在系统对话框里点「取消」时不会触发 change，只会派一个 cancel
    // （Chrome/Edge 支持）。不接这个事件的话，input 节点会一直挂在 body 上，
    // 那个 promise 也永远不 settle —— 调用方的 await 就卡在那里。
    input.addEventListener('cancel', () => {
      cleanup();
      resolve(null);
    });
    input.onchange = () => {
      const file = input.files?.[0];
      if (file === undefined) {
        cleanup();
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        cleanup();
        resolve(typeof reader.result === 'string' ? reader.result : null);
      };
      reader.onerror = () => {
        cleanup();
        resolve(null);
      };
      reader.readAsText(file);
    };
    input.click();
  });
}

export interface ImportResult {
  ok: boolean;
  message: string;
}

/**
 * 把一份导出的 JSON 装回画布。
 *
 * 做成一条可撤销的 patch，而不是「换掉整个文档」：
 * 导错了按一次撤销就回去了 —— 这条和 Agent 的改动享同一套后悔机制。
 */
export function importJson(store: CanvasStoreApi, text: string): ImportResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: '这个文件不是 JSON，可能是别的格式。' };
  }
  return importCanvas(store, raw);
}

export function importCanvas(store: CanvasStoreApi, raw: unknown): ImportResult {
  const doc = parseDoc(raw);
  if (doc === null) {
    return { ok: false, message: '文件里没有能认出来的画布数据（版本不对或者缺字段）。' };
  }
  if (doc.elements.length === 0) {
    return { ok: false, message: '这份画布是空的，导入会把现在的东西全清掉，先不做了。' };
  }

  const existing = store.listElements();
  const keepIds = new Set(existing.map((el) => el.id));
  const usedIds = new Set<string>(keepIds);
  const idMap = new Map<string, string>();

  // 目标文件里的 id 和现在撞了就换一个，同时记下映射表，
  // 后续把所有连线的 from/to 端点一起改写过去，避免导入后连线断链飞到 (0,0)。
  const renamed = doc.elements.map((element, index) => {
    if (!keepIds.has(element.id) && !usedIds.has(element.id)) {
      usedIds.add(element.id);
      return element;
    }
    let nextId = `${element.id}-i${index}`;
    let bump = 1;
    while (usedIds.has(nextId)) {
      nextId = `${element.id}-i${index}-${bump}`;
      bump += 1;
    }
    usedIds.add(nextId);
    idMap.set(element.id, nextId);
    return { ...element, id: nextId };
  });

  const remapEndpoint = (ep: ConnectorEndpoint): ConnectorEndpoint => {
    if (ep.kind !== 'element') return ep;
    const mapped = idMap.get(ep.elementId);
    return mapped === undefined ? ep : { ...ep, elementId: mapped };
  };

  const importedElements: CanvasElement[] = renamed.map((element) => {
    if (!isConnector(element)) return element;
    return {
      ...element,
      from: remapEndpoint(element.from),
      to: remapEndpoint(element.to),
    };
  });

  const patch: CanvasPatch = {
    id: `import-${Date.now()}`,
    ops: [
      ...existing.map((element) => ({ kind: 'remove' as const, element })),
      ...importedElements.map((element) => ({ kind: 'add' as const, element })),
    ],
    source: 'user',
    summary: `导入画布「${doc.title}」：${doc.elements.length} 个元素`,
    createdAt: new Date().toISOString(),
  };
  try {
    // 走 applyUserPatch 而不是底层 applyPatch：导入要能撤销、也要进操作日志。
    store.applyUserPatch(patch);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '导入失败。' };
  }
  return { ok: true, message: `导入完成：${doc.elements.length} 个元素。不想要了就按撤销。` };
}
