/**
 * search_elements —— 在画布上按关键词找元素。
 *
 * 为什么要有这个工具：画布大了之后，「把整张画布列一遍」既费 token 又淹掉重点。
 * 用户说「把登录那部分删掉」时，模型需要的是「哪几个元素跟登录有关」，不是 200 个元素。
 * 这也是 Anthropic 那篇写工具的文章里的核心建议：给模型 search，而不是 list。
 *
 * 它**绝不改画布**：patch 恒为 null。所以 risk 是 low、不用二次确认 ——
 * 只看不写的东西弹确认只会训练用户闭眼点「同意」。
 */
import type { ElementDigest, ElementRetriever, ToolContext, ToolDefinition, ValidationIssue } from '../protocol';
import { ok } from '../protocol';
import { createKeywordRetriever } from '../context/retriever';

/** 一次最多回多少条。再多模型也读不完，只会把上下文挤满。 */
export const MAX_SEARCH_RESULTS = 50;

/** 消息里最多列几个名字，剩下的用「等」带过。 */
const MESSAGE_LIST_LIMIT = 8;

export interface SearchElementsArgs {
  query: string;
  limit?: number;
}

export interface SearchElementsData {
  query: string;
  matches: ElementDigest[];
  count: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validate(args: unknown): { ok: true; value: SearchElementsArgs } | { ok: false; errors: ValidationIssue[] } {
  if (!isPlainObject(args)) {
    return { ok: false, errors: [{ path: '', message: '入参必须是一个对象，形如 { "query": "要找什么" }。' }] };
  }

  const { query, limit } = args;

  if (typeof query !== 'string') {
    return { ok: false, errors: [{ path: 'query', message: 'query 必须是字符串，写清楚要找什么。' }] };
  }
  if (query.trim() === '') {
    return {
      ok: false,
      errors: [{ path: 'query', message: 'query 不能是空的 —— 说清楚要找什么，比如「便签」或者「登录」。' }],
    };
  }

  if (limit !== undefined) {
    if (typeof limit !== 'number' || !Number.isInteger(limit)) {
      return { ok: false, errors: [{ path: 'limit', message: 'limit 必须是整数。' }] };
    }
    if (limit < 1) {
      return { ok: false, errors: [{ path: 'limit', message: 'limit 至少是 1。' }] };
    }
    if (limit > MAX_SEARCH_RESULTS) {
      return {
        ok: false,
        errors: [
          {
            path: 'limit',
            code: 'LIMIT_EXCEEDED',
            message: `limit 最多是 ${MAX_SEARCH_RESULTS}。要更多的话缩小 query 的范围。`,
          },
        ],
      };
    }
  }

  return { ok: true, value: { query: query.trim(), limit: limit as number | undefined } };
}

/** 一句话概括一条命中的元素，给消息用。 */
function describeMatch(d: ElementDigest): string {
  const text = d.text.trim();
  return text === '' ? d.id : `${d.id}「${text.length > 16 ? `${text.slice(0, 16)}…` : text}」`;
}

export function createSearchElementsTool(
  retriever: ElementRetriever = createKeywordRetriever(),
): ToolDefinition<SearchElementsArgs, SearchElementsData> {
  return {
    name: 'search_elements',
    title: '检索元素',
    description:
      '在当前画布上按关键词找元素，返回它们的 id、类型、文字和位置。**只看不改，不会动画布上的任何东西。** ' +
      '画布上元素很多、你不确定用户说的是哪个的时候，先用它缩小范围，比把整张画布列一遍省得多。' +
      '关键词可以是元素的文字、id，也可以是类型名（文本 / 形状 / 便签 / 连线 / 矩形 / 椭圆 / 菱形）。',

    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '要找什么。可以直接写用户的原话，比如「把开始那个框删掉」或者「便签」。',
        },
        limit: {
          type: 'integer',
          description: `最多返回几条，默认 10，上限 ${MAX_SEARCH_RESULTS}。`,
          minimum: 1,
          maximum: MAX_SEARCH_RESULTS,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },

    risk: 'low',
    requiresConfirmation: false,

    validate,

    async execute(args: SearchElementsArgs, ctx: ToolContext) {
      const matches = await retriever.search(args.query, ctx.canvas, args.limit, ctx.signal);

      const message =
        matches.length === 0
          ? `画布上没有和「${args.query}」相关的元素。换个说法再试，或者直接说你想新建什么。`
          : `找到 ${matches.length} 个和「${args.query}」相关的元素：${matches
              .slice(0, MESSAGE_LIST_LIMIT)
              .map(describeMatch)
              .join('、')}${matches.length > MESSAGE_LIST_LIMIT ? ' 等' : ''}`;

      // patch 恒为 null：这个工具从头到尾没碰过画布。
      return ok<SearchElementsData>({ query: args.query, matches, count: matches.length }, null, message);
    },
  };
}

/** 默认实例：关键词检索。换成语义检索时换掉注入的 retriever 即可，工具本身不用改。 */
export const searchElementsTool = createSearchElementsTool();
