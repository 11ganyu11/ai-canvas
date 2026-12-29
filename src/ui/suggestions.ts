import type { ElementType } from '../types/canvas';

/**
 * 「试试这几句」里的建议 —— **每次打开都不一样**。
 *
 * 为什么不能写死四句：写死的建议放三天就变成墙纸，用户读到第二遍就不再看了，
 * 还会以为产品只有这四件事能做。这几句的职责是「告诉新来的人这个画布能干什么」，
 * 所以它要**跟着画布现在的样子**和**这次打开的种子**变：
 *
 * - 空画布只推「画点什么」，绝不会让你去整理一张白纸；
 * - 有重复内容就推「合并掉」，有孤立节点就推「接上」；
 * - 有历史才推「总结历史」，选中的东西多了才推「套个样式」；
 * - 同一类（比如四个都是「画图」）不会占满四个位置 —— 那不像建议，像清单。
 *
 * **不用 `Math.random()`**：种子由调用方给（打开时间 / 「换一批」按钮的计数），
 * 这样同样的种子永远给出同样的四句 —— 可测、可复现，也不会在 StrictMode
 * 双渲染时闪一下换一套。
 */

export interface SuggestionFacts {
  /** 种子：同一个种子给同一批建议。 */
  seed: number;
  elementCount: number;
  connectorCount: number;
  countsByType: Partial<Record<ElementType, number>>;
  /** 体检结论的类别（`analyzeCanvas().findings` 去重后的 kind）。 */
  findingKinds: readonly string[];
  historyCount: number;
  selectionCount: number;
  title?: string;
}

export type SuggestionCategory = 'draw' | 'tidy' | 'explain' | 'export' | 'history' | 'style';

export interface Suggestion {
  text: string;
  category: SuggestionCategory;
  /** 只在这些条件下才出现。 */
  when?: (facts: SuggestionFacts) => boolean;
  /**
   * 「画布现在真的有这个问题」的那几条 —— 它们**优先入选**。
   * 随机永远可能漏掉最该说的那一句：桌上有两段重复内容，四次刷新都没提到「合并」，
   * 用户就不会知道这个功能存在。随机只负责「其余的」，该说的必须说。
   */
  strong?: boolean;
}

const has = (facts: SuggestionFacts, kind: string): boolean => facts.findingKinds.includes(kind);
const isEmptyCanvas = (facts: SuggestionFacts): boolean => facts.elementCount === 0;

/** 画图的话题池 —— 按种子挑，换一批就换一个题目。 */
export const DRAW_TOPICS: readonly string[] = [
  '用户登录',
  '下单到发货',
  '退款审批',
  '请假申请',
  '内容审核',
  '报销流程',
];

export const SUGGESTION_POOL: readonly Suggestion[] = [
  // —— 画图类 ——
  {
    text: '画一张用户登录流程图，要有失败分支',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 0,
  },
  {
    text: '画一张下单到发货的流程图，要有判断分支',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 1,
  },
  {
    text: '画一张退款审批的流程图，标清「是」和「否」',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 2,
  },
  {
    text: '画一个「课程作业分工」的思维导图，每人三件事',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 3,
  },
  {
    text: '画一个电商网站的信息架构图，分三层',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 4,
  },
  {
    text: '画一张内容审核的流程图，把驳回的分支也画出来',
    category: 'draw',
    when: (facts) => facts.seed % 6 === 5,
  },

  // —— 看看 / 说说 ——
  {
    text: '说说这张画布在讲什么',
    category: 'explain',
    when: (facts) => !isEmptyCanvas(facts),
  },
  {
    text: '这张图还有哪些地方可以改',
    category: 'explain',
    when: (facts) => !isEmptyCanvas(facts),
  },
  {
    text: '哪些元素还没连起来',
    category: 'explain',
    when: (facts) => !isEmptyCanvas(facts) && facts.connectorCount === 0,
  },

  // —— 整理 ——
  {
    text: '把这张画布上重叠的东西排开',
    category: 'tidy',
    strong: true,
    when: (facts) => !isEmptyCanvas(facts) && (has(facts, 'overlap') || has(facts, 'nearly_aligned')),
  },
  {
    text: '把重复的内容合并掉，只留一份',
    category: 'tidy',
    strong: true,
    when: (facts) => has(facts, 'duplicate'),
  },
  {
    text: '把没连起来的元素接上',
    category: 'tidy',
    strong: true,
    when: (facts) => has(facts, 'isolated'),
  },
  {
    text: '一键整理：相关的放一块，不相关的分开',
    category: 'tidy',
    when: (facts) => facts.elementCount >= 4,
  },

  // —— 改样子 ——
  {
    text: '给这张图加个大标题',
    category: 'style',
    when: (facts) => (facts.countsByType.text ?? 0) === 0 && !isEmptyCanvas(facts),
  },
  {
    text: '给选中的元素套上「面板」样式，看起来像一组',
    category: 'style',
    strong: true,
    when: (facts) => facts.selectionCount >= 2,
  },
  {
    text: '把连线的箭头改成「只是关联」的无箭头样式',
    category: 'style',
    when: (facts) => facts.connectorCount > 0,
  },

  // —— 带走 / 回顾 ——
  {
    text: '导出前检查一下有没有文字被遮挡',
    category: 'export',
    when: (facts) => !isEmptyCanvas(facts),
  },
  {
    text: '总结一下这张画布的改动历史',
    category: 'history',
    strong: true,
    when: (facts) => facts.historyCount > 0,
  },
];

/** 32 位整数哈希 + mulberry32 —— 小、快、够均匀，且**完全可复现**。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 挑几条建议。规则：
 * 1. 先按 `when` 过滤出**此刻讲得通**的；
 * 2. 同一类别最多两条（否则四条「画图」看着像清单不像建议）；
 * 3. 剩下位置按种子打乱后补齐 —— 所以「换一批」真的会换。
 */
export function pickSuggestions(facts: SuggestionFacts, count = 4): string[] {
  const random = mulberry32(facts.seed);
  const usable = SUGGESTION_POOL.filter((item) => item.when === undefined || item.when(facts));

  // 洗牌（Fisher–Yates）—— 顺序由种子决定，可复现
  const shuffled = [...usable];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const a = shuffled[i] as Suggestion;
    const b = shuffled[j] as Suggestion;
    shuffled[i] = b;
    shuffled[j] = a;
  }

  const picked: Suggestion[] = [];
  const perCategory = new Map<SuggestionCategory, number>();
  const limitPerCategory = Math.max(1, Math.ceil(count / 3)); // 4 条 → 每类最多 2 条
  /** 强相关的先占位，但最多占一半 —— 否则「换一批」就换不动了。 */
  const strongBudget = Math.max(1, Math.floor(count / 2));

  const take = (item: Suggestion): boolean => {
    if (picked.length >= count) return false;
    const used = perCategory.get(item.category) ?? 0;
    if (used >= limitPerCategory) return false;
    perCategory.set(item.category, used + 1);
    picked.push(item);
    return true;
  };

  let strongTaken = 0;
  for (const item of shuffled) {
    if (strongTaken >= strongBudget) break;
    if (item.strong !== true) continue;
    if (take(item)) strongTaken += 1;
  }

  for (const item of shuffled) {
    if (picked.length >= count) break;
    if (picked.includes(item)) continue;
    take(item);
  }

  // 类别配额没填满时放宽一次（宁可同类多一条，也不要少于 count 条空气）
  for (const item of shuffled) {
    if (picked.length >= count) break;
    if (picked.includes(item)) continue;
    picked.push(item);
  }

  return picked.map((item) => item.text);
}

/** 离线助手只展示能实际操作的指令。空白画布上的便签示例随批次更新。 */
export function mockSuggestions(facts: SuggestionFacts, guide: boolean): string[] {
  const notes = ['确认本周目标', '周五前复盘进度', '整理会议记录', '检查交付清单'];
  const items = ['帮我画一个流程图', '加个便签：' + notes[facts.seed % notes.length]];
  if (facts.elementCount) {
    if (!guide && facts.elementCount > 1) items.push('整理一下画布布局');
    if (facts.historyCount > 0 && facts.seed % 2 === 0) items.push('回顾最近的改动');
    items.push('画布体检', '说说画布上有什么');
  } else {
    items.push('记一下：' + notes[(facts.seed + 1) % notes.length]);
  }
  return items.slice(0, 4);
}

/** 从元素/体检结果里抽出建议需要的事实（放在这里，UI 和测试共用一份）。 */
/**
 * 「换一批」用的新种子。
 *
 * 只 +1 的话，同一秒内连点两次会拿到同一批（种子一样）；只按时间的话，
 * 相隔一秒点两次也可能撞上。两者相加：**保证跟上一批不同**，同时每次仍然
 * 不一样 —— 这两条都是用户能立刻看出来的。
 */
export function nextSuggestionSeed(previous: number, now: number = Date.now()): number {
  const bump = 1 + (Math.floor(now / 1000) % 97);
  return (previous + bump) % 1_000_000;
}

export function factsFrom(response: {
  seed: number;
  elements: readonly { type: ElementType }[];
  connectorCount: number;
  findingKinds: readonly string[];
  historyCount: number;
  selectionCount: number;
  title?: string;
}): SuggestionFacts {
  const countsByType: Partial<Record<ElementType, number>> = {};
  for (const element of response.elements) {
    countsByType[element.type] = (countsByType[element.type] ?? 0) + 1;
  }
  return {
    seed: response.seed,
    elementCount: response.elements.length,
    connectorCount: response.connectorCount,
    countsByType,
    findingKinds: response.findingKinds,
    historyCount: response.historyCount,
    selectionCount: response.selectionCount,
    ...(response.title === undefined ? {} : { title: response.title }),
  };
}
