import {
  getElementBounds,
  isConnector,
  type CanvasElement,
  type ElementId,
  type ElementType,
  type ShapeElement,
} from '../types/canvas';

/**
 * 画布内的文字检索：把一句话切成词、给每个元素打分。
 *
 * 放在 `canvas/` 而不是 `agent/`，因为**两个地方都要用**：
 * Agent 的 `search_elements` 工具用它找元素，界面上「搜索元素并高亮」
 * 也用它。各写一套的下场是同一个提问在两处给出不同的结果 —— 用户会
 * 以为其中一个是坏的。
 *
 * 为什么不上分词器：一张画布撑死几百个元素，标点和大小的开销都比命中率
 * 重要。中文二元组对中文够用了，而且没有词典就永远不会「切错词」。
 */

export const TYPE_NAMES: Record<ElementType, string> = {
  text: '文本',
  shape: '形状',
  note: '便签',
  connector: '连线',
};

export const SHAPE_NAMES: Record<ShapeElement['shape'], string> = {
  rect: '矩形',
  rounded: '圆角矩形',
  ellipse: '椭圆',
  diamond: '菱形',
  triangle: '三角形',
  hexagon: '六边形',
  cylinder: '圆柱',
};

/** 命中位置的分值。文字最可信，id 其次，类型名只是兜底。 */
export const TEXT_WEIGHT = 3;
export const ID_WEIGHT = 2;
export const TYPE_WEIGHT = 1;
/** 所有词都命中，说明这不是碰巧撞上一个字。 */
export const FULL_MATCH_BONUS = 2;
/** 默认返回条数。 */
export const DEFAULT_SEARCH_LIMIT = 10;

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;

function isCjk(ch: string): boolean {
  return CJK.test(ch);
}

export function typeNameOf(el: CanvasElement): string {
  if (el.type === 'shape') return `${TYPE_NAMES.shape} ${SHAPE_NAMES[el.shape]}`;
  return TYPE_NAMES[el.type];
}

/** 连线的「文字」是 label —— 它的 text 字段根本不存在，别去读。 */
export function textOf(el: CanvasElement): string {
  return el.type === 'connector' ? el.label : el.text;
}

/**
 * 把一句人话切成检索用的词。
 *
 * 中文按**二元组**切（「进入首页」→ 进入 / 入首 / 首页），英文数字按空白和标点切。
 * 这样不需要词典，「把开始那个框删掉」也能切出「开始」。
 */
export function queryTerms(raw: string): string[] {
  const text = raw.toLowerCase();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    if (term === '' || seen.has(term)) return;
    seen.add(term);
    out.push(term);
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (isCjk(ch)) {
      let j = i;
      while (j < text.length && isCjk(text[j]!)) j += 1;
      const run = text.slice(i, j);
      if (run.length === 1) {
        push(run);
      } else {
        for (let k = 0; k + 2 <= run.length; k += 1) push(run.slice(k, k + 2));
      }
      i = j;
    } else if (WORD_CHAR.test(ch)) {
      let j = i;
      while (j < text.length && !isCjk(text[j]!) && WORD_CHAR.test(text[j]!)) j += 1;
      push(text.slice(i, j));
      i = j;
    } else {
      i += 1;
    }
  }

  return out;
}

/** 单个元素对一组词的分值。0 分表示不相关，不返回。 */
export function scoreElement(el: CanvasElement, terms: readonly string[]): number {
  if (terms.length === 0) return 0;

  const text = textOf(el).toLowerCase();
  const id = el.id.toLowerCase();
  const typeHay = typeNameOf(el).toLowerCase();

  let score = 0;
  let matched = 0;
  for (const term of terms) {
    if (text.includes(term)) {
      score += TEXT_WEIGHT;
      matched += 1;
    } else if (id.includes(term)) {
      score += ID_WEIGHT;
      matched += 1;
    } else if (typeHay.includes(term)) {
      score += TYPE_WEIGHT;
      matched += 1;
    }
  }

  if (score === 0) return 0;
  return matched === terms.length ? score + FULL_MATCH_BONUS : score;
}

export interface TextSearchHit<El extends CanvasElement = CanvasElement> {
  element: El;
  score: number;
}

/**
 * 在画布上找和这句话相关的元素。
 *
 * 同分按 id 排 —— 不定序会让「同样的提问每次给的东西不一样」，
 * 界面上表现为高亮框乱跳，缓存也全失效。
 */
export function searchElements<El extends CanvasElement>(
  elements: readonly El[],
  query: string,
  limit = 20,
): Array<TextSearchHit<El>> {
  const terms = queryTerms(query);
  if (terms.length === 0) return [];
  const hits: Array<TextSearchHit<El>> = [];
  for (const element of elements) {
    const score = scoreElement(element, terms);
    if (score > 0) hits.push({ element, score });
  }
  hits.sort((a, b) => b.score - a.score || a.element.id.localeCompare(b.element.id));
  return limit > 0 ? hits.slice(0, limit) : hits;
}

/** 只想要 id 的调用方（比如「高亮匹配到的元素」）。 */
export function searchElementIds(elements: readonly CanvasElement[], query: string, limit = 20): ElementId[] {
  const lookup = (id: ElementId): CanvasElement | undefined => elements.find((el) => el.id === id);
  return searchElements(elements, query, limit)
    // 范围是给「把它挪到看得见的地方」用的，连线自己跟着端点走，不用单独算
    .filter((hit) => !isConnector(hit.element))
    .map((hit) => hit.element.id)
    .filter((id) => {
      const el = lookup(id);
      return el !== undefined && !isConnector(el) && Number.isFinite(getElementBounds(el).x);
    });
}
/**
 * 同义词表 —— 这是「猜不到字面」那一半的救命稻草。
 *
 * 用户说「把付款那个框删掉」，而画布上写的是「支付」：二元组切出来是
 * 「付款」「款那」「那个」……一个都撞不上，模型只能反问「哪个？」。
 * 一张画布上的词是有限的，几百条同义词就够覆盖绝大多数说法差。
 *
 * 只往里加**同一个意思的不同说法**，不要加「相关词」（「支付」和「订单」
 * 相关但不是一回事，加进去会让「删掉支付」顺带高亮订单）。
 */
export const SYNONYMS: Record<string, readonly string[]> = {
  删除: ['删掉', '删去', '去掉', '移除', '干掉了', '拿掉'],
  新建: ['添加', '增加', '加一个', '创建', '插入'],
  修改: ['改一下', '改成', '调整', '更新', '换个'],
  开始: ['起点', '起始', '开头'],
  结束: ['终点', '结尾', '完成'],
  登录: ['登陆', 'signin', 'sign in', 'log in'],
  注册: ['signup', 'sign up'],
  支付: ['付款', '结算', '付钱'],
  退款: ['退货', '退钱'],
  便签: ['便利贴', 'note', '贴纸'],
  文本: ['文字', '标题', 'text'],
  连线: ['箭头', '关系线', '连接线', '线'],
  判断: ['条件', '分支', '是否'],
  矩形: ['方块', '方框', 'rect'],
  菱形: ['钻石', 'diamond'],
  椭圆: ['圆形', '圆', 'ellipse'],
  流程: ['步骤', '流程', '过程'],
  用户: ['使用者', 'customer', 'user'],
  订单: ['单子', 'order'],
  数量: ['个数', '多少'],
};

/** 把一组词扩展成「原词 + 同义词」。保持顺序、去重 —— 稳定排序才好测。 */
export function expandTerms(terms: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (term: string): void => {
    if (term === '' || seen.has(term)) return;
    seen.add(term);
    out.push(term);
  };
  for (const term of terms) {
    push(term);
    const extra = SYNONYMS[term];
    if (extra !== undefined) for (const synonym of extra) push(synonym);
    // 反过来查：「付款」在表里是别人的同义词，也得算上
    for (const [key, list] of Object.entries(SYNONYMS)) {
      if (list.includes(term)) push(key);
    }
  }
  return out;
}

/** 带同义词扩展的检索。`search_elements` 和界面搜索都用这个。 */
export function searchElementsSemantic<El extends CanvasElement>(
  elements: readonly El[],
  query: string,
  limit = 20,
): Array<TextSearchHit<El>> {
  const terms = expandTerms(queryTerms(query));
  if (terms.length === 0) return [];
  const hits: Array<TextSearchHit<El>> = [];
  for (const element of elements) {
    const score = scoreElement(element, terms);
    if (score > 0) hits.push({ element, score });
  }
  hits.sort((a, b) => b.score - a.score || a.element.id.localeCompare(b.element.id));
  return limit > 0 ? hits.slice(0, limit) : hits;
}