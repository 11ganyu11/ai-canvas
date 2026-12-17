/**
 * 把体检结论压成「一条能挂在画布上的提示」。
 *
 * 为什么要这么一层：`analyzeCanvas()` 是给模型看的完整报告（五类结论、每条都带
 * 建议），直接摊到界面上就是刷屏。界面上只需要回答三个问题：
 *   1. 有没有事（一条都不许有 → 返回 null，干净画布绝对不许多嘴）；
 *   2. 先说哪一条（有 `warn` 就先说 `warn`，`info` 只是提一句）；
 *   3. 「看一下」要选中谁（把所有相关 id 去重收拢）。
 *
 * 纯函数：输入报告 → 输出一条提示。不碰 store、不碰 React，才能拿 JSON 断言。
 */

import type { AnalysisReport, Finding, FindingKind } from '../agent/analysis';
import type { ElementId } from '../types/canvas';

/** 「看一下」一次最多选中多少个。再多就不是「看」了，是把整张画布框进来。 */
export const NOTICE_MAX_IDS = 40;

/** 提示里最多念几条结论。一条标题就够长，三行以上就是一段文章了。 */
export const NOTICE_MAX_LINES = 3;

/** 用户点过「忽略」的异常条目指纹集合存在哪儿。sessionStorage：刷新还认，关掉重开重新提示。 */
export const HEALTH_DISMISS_KEY = 'ai-canvas.health.dismissed';
export const HEALTH_DISMISSED_ITEMS_KEY = 'ai-canvas.health.dismissed-items';

/** 读写用哪个 Storage。默认 sessionStorage；给测试留一个注入口（node 里没有它）。 */
export type SignatureStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storageOf(storage?: SignatureStorage | null): SignatureStorage | null {
  if (storage !== undefined) return storage;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** 读上次「先不管」的指纹。读不到（隐私模式、node、旧浏览器）就当没有。 */
export function loadDismissedSignature(storage?: SignatureStorage | null): string | null {
  try {
    return storageOf(storage)?.getItem(HEALTH_DISMISS_KEY) ?? null;
  } catch {
    return null;
  }
}

/** 记下「先不管」。传 null 表示清掉（问题已经没了）。 */
export function saveDismissedSignature(signature: string | null, storage?: SignatureStorage | null): void {
  try {
    if (signature === null) storageOf(storage)?.removeItem(HEALTH_DISMISS_KEY);
    else storageOf(storage)?.setItem(HEALTH_DISMISS_KEY, signature);
  } catch {
    /* 存不了就算了，大不了下次再提示一遍 */
  }
}

/** 读取被用户逐条忽略的异常条目指纹集合。 */
export function loadDismissedItems(storage?: SignatureStorage | null): string[] {
  try {
    const raw = storageOf(storage)?.getItem(HEALTH_DISMISSED_ITEMS_KEY);
    if (raw === null || raw === undefined) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 保存被用户逐条忽略的异常条目指纹集合。 */
export function saveDismissedItems(items: readonly string[], storage?: SignatureStorage | null): void {
  try {
    const store = storageOf(storage);
    if (store === null) return;
    if (items.length === 0) store.removeItem(HEALTH_DISMISSED_ITEMS_KEY);
    else store.setItem(HEALTH_DISMISSED_ITEMS_KEY, JSON.stringify([...new Set(items)]));
  } catch {
    /* 隐私模式忽略 */
  }
}

export interface HealthNoticeItem {
  kind: FindingKind;
  title: string;
  detail: string;
  suggestion: string;
  elementIds: ElementId[];
  /** 单条异常的稳定指纹，供用户逐条移除提醒（不修改画布元素）。 */
  signature: string;
}

export interface HealthNotice {
  /**
   * 界面徽标只报真正画错的硬伤（`warn`：图形/便签互相遮挡重叠、连线交叉、非占位字内容重复）。
   * 像「差几像素对齐」「暂未连线」「重试回边向上」这类 info 级别提示容易误报，不再打扰界面。
   */
  tone: 'warn';
  /** 硬伤总条数。 */
  count: number;
  /** 第一条摘要。 */
  headline: string;
  /** 其余硬伤标题拼接（最多显示 NOTICE_MAX_LINES 条）。 */
  detail: string;
  /** 点开顶栏徽标后逐条展示的明细列表。 */
  items: HealthNoticeItem[];
  /** 「选中全部异常」涉及的元素（去重、按出现顺序）。 */
  elementIds: ElementId[];
  /** 内容指纹：只看硬伤类别 + 涉及元素 id，与坐标和顺序无关。 */
  signature: string;
}

/** 单条异常指纹：`kind:sortedIds`。 */
export function findingSignature(finding: Pick<Finding, 'kind' | 'elementIds'>): string {
  return `${finding.kind}:${[...finding.elementIds].sort().join(',')}`;
}

/** 指纹：结论按 kind + ids 归一化后排序拼起来。与 findings 的先后顺序无关。 */
export function noticeSignature(findings: readonly Finding[]): string {
  return findings.map(findingSignature).sort().join('|');
}

function uniqueIds(findings: readonly Finding[]): ElementId[] {
  const seen = new Set<ElementId>();
  const ids: ElementId[] = [];
  for (const finding of findings) {
    for (const id of finding.elementIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= NOTICE_MAX_IDS) return ids;
    }
  }
  return ids;
}

function firstLine(finding: Finding): string {
  return finding.title.trim();
}

/**
 * 报告 → 顶栏静默体检徽标数据。
 * 仅在存在未被忽略的 `warn` 级别真实硬伤时返回数据；
 * 只有 `info` 级别吹毛求疵或全部已被逐条忽略时返回 `null`。
 */
export function buildHealthNotice(
  report: AnalysisReport,
  dismissedItemSignatures: ReadonlySet<string> = new Set(),
): HealthNotice | null {
  const warns = report.findings.filter(
    (finding) => finding.severity === 'warn' && !dismissedItemSignatures.has(findingSignature(finding)),
  );
  if (warns.length === 0) return null;

  const [first, ...rest] = warns;
  const lines = rest.slice(0, NOTICE_MAX_LINES - 1).map(firstLine);

  return {
    tone: 'warn',
    count: warns.length,
    headline: warns.length === 1 ? firstLine(first!) : `${warns.length} 处异常 · ${firstLine(first!)}`,
    detail: lines.join(' · '),
    items: warns.map((item) => ({
      kind: item.kind,
      title: firstLine(item),
      detail: item.detail,
      suggestion: item.suggestion,
      elementIds: [...item.elementIds],
      signature: findingSignature(item),
    })),
    elementIds: uniqueIds(warns),
    signature: noticeSignature(warns),
  };
}
