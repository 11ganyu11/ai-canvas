import { actorDisplayName, type CanvasPatch, type ElementId } from '../types/canvas';

/**
 * 操作日志的分组与展开。
 *
 * 为什么要有这一层：画布改一次就写一条 patch，用户拖一下要挪三个框就是三条，
 * 一个 Agent 轮次建一整张流程图能写五六条。日志面板直接铺开列出来，
 * 十几次改动之后屏幕上就只剩下一堵字墙，谁也看不出「刚才那一下到底干了什么」。
 *
 * 分组的口径是**只合并连着的同类**：用户改、用户改、Agent 改、用户改 ——
 * 中间那条 Agent 是分界线，不能把两段用户操作并成一组。
 * 这不是为了好看，是因为「连着做的一串操作」才是用户心里的一次动作，
 * 中间插了别人的操作就说明那是两次。
 *
 * 纯函数，不碰 DOM，也不认识 React。
 */

/** 日志面板最多铺几组（一组可能含很多条，展开才看得到）。 */
export const MAX_LOG_GROUPS = 6;

/** 展开一条时，同一类元素最多列几个 id，超了写「等 N 个」。 */
export const MAX_IDS_PER_KIND = 6;

export interface LogGroup {
  /** 组里第一条 patch 的 id —— 用它当 React key，重启恢复后也不会重。 */
  id: string;
  source: CanvasPatch['source'];
  /**
   * 这一组是谁改的。
   *
   * 分组要连 actor 一起比：两个不同的人在同一个来源下各改各的，
   * 并成一组就再也分不出「谁改了什么」—— 而那正是多人场景下日志唯一的用处。
   * 老日志没有这个字段，`undefined` 和 `undefined` 相等，照样合并。
   */
  actor: CanvasPatch['actor'];
  /** 从旧到新。 */
  entries: CanvasPatch[];
}

export interface LogEntryDetail {
  added: ElementId[];
  updated: ElementId[];
  removed: ElementId[];
  /** 一行汉字版，没有 op 时是空串。 */
  detail: string;
}

/** 收起那一行左边的「用户 / Agent / 系统」小标。 */
export function sourceLabel(source: CanvasPatch['source']): string {
  return SOURCE_LABEL[source];
}

const SOURCE_LABEL: Record<CanvasPatch['source'], string> = {
  user: '用户',
  agent: 'Agent',
  system: '系统',
};

/**
 * 把从旧到新的 patch 列表按「连着的同类」切成组。
 *
 * `source` 和 `actor` 都要连着一样才算同一组。两个人在同一个 `source`
 * 下交替改画布，并成一组的话表头上只能写「用户 · 6 次改动」——
 * 而这六次是两个不同的人干的，展开也看不出来。
 */
export function groupLog(patches: readonly CanvasPatch[]): LogGroup[] {
  const groups: LogGroup[] = [];

  for (const patch of patches) {
    const last = groups[groups.length - 1];
    if (last !== undefined && last.source === patch.source && last.actor === patch.actor) {
      last.entries.push(patch);
      continue;
    }
    groups.push({ id: patch.id, source: patch.source, actor: patch.actor, entries: [patch] });
  }

  return groups;
}

/**
 * 组表头上那一小段字。
 *
 * 用户的操作显示**人名**（这才是「谁改了什么」里的那个「谁」）；
 * Agent 和系统不显示 actor —— `agent:local` 里的 local 是实现细节，
 * 写出来没人看得懂，而「Agent」本身就说明了一切。
 */
export function groupTitle(group: LogGroup): string {
  if (group.actor !== undefined) return actorDisplayName(group.actor);
  return SOURCE_LABEL[group.source];
}

/** 从 ISO 时间戳取 HH:MM。坏掉的给空串 —— 宁可少一块信息，也不要印 `Invalid Date`。 */
export function clockOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** 收起来时那一行：「用户 · 3 次改动 · 10:17」。用组里**最后一条**的时刻。 */
export function describeGroup(group: LogGroup): string {
  const label = SOURCE_LABEL[group.source];
  const last = group.entries[group.entries.length - 1];
  const clock = last === undefined ? '' : clockOf(last.createdAt);

  return clock === '' ? `${label} · ${group.entries.length} 次改动` : `${label} · ${group.entries.length} 次改动 · ${clock}`;
}

/**
 * 收起那一行的正文。
 *
 * 左边已经有一个「用户 / Agent / 系统」小标了，正文里再写一遍来源
 * 会变成「Agent Agent · 2 次改动」—— 一眼看上去像渲染坏了。
 */
export function describeGroupBody(group: LogGroup): string {
  const last = group.entries[group.entries.length - 1];
  const clock = last === undefined ? '' : clockOf(last.createdAt);
  const body = `${group.entries.length} 次改动`;

  return clock === '' ? body : `${body} · ${clock}`;
}

function idsOf(patch: CanvasPatch): { added: ElementId[]; updated: ElementId[]; removed: ElementId[] } {
  const added: ElementId[] = [];
  const updated: ElementId[] = [];
  const removed: ElementId[] = [];

  for (const op of patch.ops) {
    if (op.kind === 'add') added.push(op.element.id);
    else if (op.kind === 'remove') removed.push(op.element.id);
    else updated.push(op.after.id);
  }

  return { added, updated, removed };
}

function listIds(label: string, ids: readonly ElementId[]): string {
  if (ids.length === 0) return '';
  if (ids.length <= MAX_IDS_PER_KIND) return `${label} ${ids.join('、')}`;
  return `${label} ${ids.slice(0, MAX_IDS_PER_KIND).join('、')} 等 ${ids.length} 个`;
}

/** 展开一条改动之后看到的细节：动了哪些元素、怎么动的。 */
export function detailOf(patch: CanvasPatch): LogEntryDetail {
  const { added, updated, removed } = idsOf(patch);
  const parts = [
    listIds('新增', added),
    listIds('更新', updated),
    listIds('删除', removed),
  ].filter((part) => part !== '');

  return { added, updated, removed, detail: parts.join('；') };
}
