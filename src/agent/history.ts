import { actorDisplayName, type CanvasPatch, type PatchSource } from '../types/canvas';

/**
 * 把操作日志（append-only 的履历）压成一段人和模型都能读的东西。
 *
 * 为什么单独一个文件、而且全是纯函数：这是「基于画布历史做版本总结/汇报文案」
 * 的底座。工具层只负责把它交给模型，模型负责把它写成给人看的散文 ——
 * **总结是模型的活，把事实摆整齐是我们的活**。
 *
 * 和 review_canvas 一样的原则：`stats` 覆盖整份日志，`entries` 才是被
 * limit 切过的那一段。给模型看「最近 5 条」的时候，它同时要知道「一共 200 条」，
 * 否则会说「这张画布一共就改了 5 次」。
 */

/** 默认给模型看多少条。再多就只是浪费 token，模型也不会逐条念。 */
export const DEFAULT_HISTORY_LIMIT = 30;

/** 上限。日志本身最多 200 条（`DEFAULT_MAX_LOG`），要更多也没得给。 */
export const MAX_HISTORY_LIMIT = 200;

export interface HistoryEntry {
  id: string;
  /** `14:30`。时间戳坏了就是空串 —— 不能因为一个坏时间戳把整条记录丢掉。 */
  clock: string;
  actor: string;
  source: PatchSource;
  summary: string;
  /** 这一条 patch 里包含几个操作。 */
  opCount: number;
}

export interface HistoryStats {
  /** 日志总条数（不是这次返回的条数）。 */
  total: number;
  /** 这次返回了几条。 */
  shown: number;
  bySource: Record<PatchSource, number>;
  /** 按次数从多到少；次数一样按名字升序（不定序会让同样的问题每次答案不一样）。 */
  byActor: Array<{ actor: string; count: number }>;
  /** 整份日志首尾的时刻，没有日志时是空串。 */
  firstClock: string;
  lastClock: string;
}

export interface HistoryReport {
  entries: HistoryEntry[];
  stats: HistoryStats;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function clockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/**
 * `CanvasPatch.actor` 是可选字段 —— 早期写入的、或者别处构造的 patch 可能没有。
 * 这时退回按 source 说（「Agent / 用户 / 系统」），总比在汇报里印一个 undefined 强。
 */
const SOURCE_LABEL: Record<PatchSource, string> = {
  user: '用户',
  agent: 'Agent',
  system: '系统',
};

function actorOf(p: CanvasPatch): string {
  // 有 actor 就用共享的显示规则（`user:张三` → `张三`），
  // 老数据没有才回落来源标签 —— 直接拿 source 去问会得到 'user' 这种原文。
  return p.actor === undefined ? SOURCE_LABEL[p.source] : actorDisplayName(p.actor);
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return DEFAULT_HISTORY_LIMIT;
  // 0 或者负数按 1 算：返回空手会让人以为「画布没改过」。
  return Math.min(MAX_HISTORY_LIMIT, Math.max(1, Math.floor(limit)));
}

export function summarizeHistory(
  patches: readonly CanvasPatch[],
  limit: number = DEFAULT_HISTORY_LIMIT,
): HistoryReport {
  const take = clampLimit(limit);

  const bySource: Record<PatchSource, number> = { user: 0, agent: 0, system: 0 };
  const actorCounts = new Map<string, number>();
  for (const p of patches) {
    bySource[p.source] += 1;
    const who = actorOf(p);
    actorCounts.set(who, (actorCounts.get(who) ?? 0) + 1);
  }

  const byActor = [...actorCounts.entries()]
    .map(([actor, count]) => ({ actor, count }))
    .sort((a, b) => b.count - a.count || a.actor.localeCompare(b.actor));

  // 日志是 append-only 的，数组顺序就是时间顺序；取最近的在尾部。
  const recent = patches.slice(Math.max(0, patches.length - take));
  const entries: HistoryEntry[] = recent.map((p) => ({
    id: p.id,
    clock: clockOf(p.createdAt),
    actor: actorOf(p),
    source: p.source,
    summary: p.summary,
    opCount: p.ops.length,
  }));

  const first = patches[0];
  const last = patches[patches.length - 1];

  return {
    entries,
    stats: {
      total: patches.length,
      shown: entries.length,
      bySource,
      byActor,
      firstClock: first === undefined ? '' : clockOf(first.createdAt),
      lastClock: last === undefined ? '' : clockOf(last.createdAt),
    },
  };
}

export function renderHistory(report: HistoryReport): string {
  const { entries, stats } = report;
  if (stats.total === 0) return '这张画布还没有任何改动记录。';

  const who = stats.byActor.map((a) => `${a.actor} ${a.count} 次`).join('、');
  const head =
    stats.shown < stats.total
      ? `一共 ${stats.total} 次改动，动过的人有：${who}。下面是最新的 ${stats.shown} 次：`
      : `一共 ${stats.total} 次改动，动过的人有：${who}。`;

  const lines = entries.map((e, i) => {
    const when = e.clock === '' ? '' : `${e.clock} `;
    return `${i + 1}. ${when}${e.actor} —— ${e.summary}`;
  });

  return [head, ...lines].join('\n');
}
