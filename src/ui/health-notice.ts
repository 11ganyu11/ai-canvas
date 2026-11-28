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

import type { AnalysisReport, Finding } from '../agent/analysis';
import type { ElementId } from '../types/canvas';

/** 「看一下」一次最多选中多少个。再多就不是「看」了，是把整张画布框进来。 */
export const NOTICE_MAX_IDS = 40;

/** 提示里最多念几条结论。一条标题就够长，三行以上就是一段文章了。 */
export const NOTICE_MAX_LINES = 3;

/** 用户点过「先不管」的那批问题的指纹存在哪儿。sessionStorage：刷新还认，关掉重开重新提示。 */
export const HEALTH_DISMISS_KEY = 'ai-canvas.health.dismissed';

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

export interface HealthNotice {
  /**
   * `warn` = 画错了（重叠、重复）；`info` = 提一句就好（孤立、差一点对齐、层级乱）。
   * 界面靠它决定用不用醒目的颜色 —— 两档混在一起，用户会以为「没连线」和「两个框叠住」一样严重。
   */
  tone: 'warn' | 'info';
  /** 这一档里一共几条。 */
  count: number;
  /** 第一句，尽量说清「是什么问题」。 */
  headline: string;
  /** 后面几条的标题，可能为空串。 */
  detail: string;
  /** 「看一下」要选中的元素（去重、按出现顺序）。 */
  elementIds: ElementId[];
  /**
   * 内容指纹：**只看「哪类问题 + 牵涉谁」**，不看坐标和文字。
   * 用户点了「知道了」记下它；同一批问题再算一遍还是同一个指纹，就不再弹。
   * 拖着框动两像素不该让提示重来一遍 —— 那会让「知道了」看起来像坏了。
   */
  signature: string;
}

/** 指纹：结论按 kind + ids 归一化后排序拼起来。与 findings 的先后顺序无关。 */
export function noticeSignature(findings: readonly Finding[]): string {
  return findings
    .map((finding) => `${finding.kind}:${[...finding.elementIds].sort().join(',')}`)
    .sort()
    .join('|');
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
 * 报告 → 一条提示。没有结论时返回 `null`。
 *
 * 只念 `NOTICE_MAX_LINES` 条：说「共 5 条」但只写前三条，剩下两条用户点开体检才看 ——
 * 一股脑全塞进来，用户读不完，最后连第一条也跳过。
 */
export function buildHealthNotice(report: AnalysisReport): HealthNotice | null {
  const findings = report.findings;
  if (findings.length === 0) return null;

  const warns = findings.filter((finding) => finding.severity === 'warn');
  const picked = warns.length > 0 ? warns : findings;
  const [first, ...rest] = picked;
  const lines = rest.slice(0, NOTICE_MAX_LINES - 1).map(firstLine);

  return {
    tone: warns.length > 0 ? 'warn' : 'info',
    count: picked.length,
    headline: picked.length === 1 ? firstLine(first!) : `${picked.length} 处待改 · ${firstLine(first!)}`,
    detail: lines.join(' · '),
    elementIds: uniqueIds(picked),
    signature: noticeSignature(findings),
  };
}