/**
 * 干完活之后给几个「接下来可以做什么」的选项。
 *
 * 为什么需要：一轮任务结束时，用户看到的是一条结论加一堆改动，然后就静了。
 * 真正想接着往下做的时候，他得自己组织一句话 —— 而这件事比看起来难
 * （说什么、带不带约束、提不提元素名）。给两三个**具体**的下一步，等于把
 * 「组织语言」这一步替掉。
 *
 * 三条规矩：
 * 1. **具体到能直接发出去**，不是「还需要什么吗」这种空话；
 * 2. **只给 2～3 个**，多了又变成选择题；
 * 3. **跟着这一轮实际发生了什么走** —— 只查没改的时候，建议「按这个思路改」，
 *    而不是「把改好的导出」（它什么都没改，导出来还是原来那张）。
 */

export interface FollowUpFacts {
  useMock?: boolean;
  missingBranch?: boolean;
  guide?: boolean;
  hasHistory?: boolean;
  shapeCount?: number;
  /** 这一轮调用过的工具名（可能重复）。 */
  toolNames: readonly string[];
  /** 这一轮产生的改动记录条数。 */
  changeCount: number;
  /** 这一轮新建的元素数。 */
  addedCount: number;
  elementCount: number;
  connectorCount: number;
  /** 体检报出来的问题数。 */
  findingCount: number;
}

export const MAX_FOLLOW_UPS = 3;

/** 每条建议都能直接当消息发出去 —— 所以都以动词开头。 */
export const FOLLOW_UP_CANDIDATES = {
  tidy: '把刚才画的东西整理一下：同类的对齐、间距拉开',
  branches: '给每个判断节点补上「否」分支，别让流程走一半就断了',
  title: '在最上面加一个大标题和一句副标题，把这幅图说清楚',
  merge: '把重复的内容合并掉，只留一份',
  isolate: '把还没连起来的元素接上，或者删掉不需要的',
  align: '把这几块对齐到同一条边，间距也调匀',
  explain: '用一段话讲讲这张画布在说什么',
  export: '帮我检查这张图导出前还有哪些地方需要调整',
  history: '把刚才这几次改动写成一段汇报',
  apply: '按你刚才说的那个思路，直接改到画布上',
  more: '再补充两个分支，把边界情况也画上',
} as const;

function count(toolNames: readonly string[], name: string): number {
  return toolNames.filter((item) => item === name).length;
}

/**
 * 按这一轮发生了什么，挑最多 `MAX_FOLLOW_UPS` 条建议。
 *
 * 顺序不是随机的：**最可能的下一步排第一**。用户扫一眼点第一个就走，
 * 所以第一条必须和「他刚才让我做的事」挨得最近。
 */
export function suggestFollowUps(facts: FollowUpFacts): string[] {
  const out: string[] = [];
  const push = (text: string): void => {
    if (out.length >= MAX_FOLLOW_UPS) return;
    if (!out.includes(text)) out.push(text);
  };

  const drew = count(facts.toolNames, 'create_elements') + count(facts.toolNames, 'connect_elements');
  const tidied = count(facts.toolNames, 'arrange_elements') + count(facts.toolNames, 'tidy_canvas');
  const reviewed = count(facts.toolNames, 'review_canvas');
  const searched = count(facts.toolNames, 'search_elements');
  const summarized = count(facts.toolNames, 'summarize_history');
  const changed = facts.changeCount > 0;

  if (facts.useMock) {
    if (facts.missingBranch) push(FOLLOW_UP_CANDIDATES.branches);
    if (!facts.guide && facts.elementCount > 1 && !facts.toolNames.includes('tidy_canvas')) {
      push(FOLLOW_UP_CANDIDATES.tidy);
    }
    if (facts.elementCount && !facts.toolNames.includes('render_surface')) push('给这张画布做一次体检');
    if (facts.elementCount) push(FOLLOW_UP_CANDIDATES.explain);
    if (facts.hasHistory && !summarized) push('回顾最近的改动');
    if (!facts.elementCount) push('帮我画一个流程图');
    return out;
  }

  if (drew > 0) {
    // 刚画完图：最常想接着做的是「补全分支」和「排整齐」。
    if (facts.missingBranch !== false) push(FOLLOW_UP_CANDIDATES.branches);
    if (!facts.guide && !tidied && facts.elementCount > 1) push(FOLLOW_UP_CANDIDATES.tidy);
    push(FOLLOW_UP_CANDIDATES.title);
  }

  if (tidied > 0) {
    if (facts.missingBranch !== false) push(FOLLOW_UP_CANDIDATES.branches);
    push(FOLLOW_UP_CANDIDATES.explain);
    push(FOLLOW_UP_CANDIDATES.export);
  }

  if (reviewed > 0 && facts.findingCount > 0) {
    // 体检报出了问题，用户大概率就想「那你改吧」。
    push(FOLLOW_UP_CANDIDATES.apply);
    push(FOLLOW_UP_CANDIDATES.merge);
    push(FOLLOW_UP_CANDIDATES.align);
  }

  if (searched > 0 && !changed) {
    // 只查没改：替他把「查出来之后干嘛」说了。
    push(FOLLOW_UP_CANDIDATES.apply);
    push(FOLLOW_UP_CANDIDATES.explain);
  }

  if (summarized > 0) {
    push(FOLLOW_UP_CANDIDATES.apply);
    push(FOLLOW_UP_CANDIDATES.export);
  }

  if (facts.findingCount > 0 && reviewed === 0) {
    push(FOLLOW_UP_CANDIDATES.merge);
  }

  if (facts.elementCount > 1 && facts.shapeCount !== 0 && facts.connectorCount === 0) {
    push(FOLLOW_UP_CANDIDATES.isolate);
  }

  if (changed) {
    push(FOLLOW_UP_CANDIDATES.export);
  }

  if (facts.connectorCount > 0) push(FOLLOW_UP_CANDIDATES.more);
  push(FOLLOW_UP_CANDIDATES.explain);
  if (facts.hasHistory !== false) push(FOLLOW_UP_CANDIDATES.history);

  return out.slice(0, MAX_FOLLOW_UPS);
}

/** 从工具调用列表里抽工具名 —— 组件不该自己 map 一遍。 */
export function toolNamesOf(calls: readonly { name: string }[]): string[] {
  return calls.map((call) => call.name);
}
