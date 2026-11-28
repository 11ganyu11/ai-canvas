/**
 * 工具装配点 —— 把这一批工具装到一起，给 app 和测试用同一个入口。
 *
 * `createToolRegistry()` 刻意**不硬编码任何工具**（新增工具不该去改 registry），
 * 所以「我们到底有哪些工具」这件事需要一个明确的家。这个文件就是那个家：
 * app 只 import 它，测试只 import 它，文档里说的「5 个工具」也是它。
 */
import type { ElementRetriever, ToolDefinition, ToolRegistry } from '../protocol';
import { arrangeElementsTool } from './arrange-elements';
import { connectElementsTool } from './connect-elements';
import { createElementsTool } from './create-elements';
import { deleteElementsTool } from './delete-elements';
import { renderSurfaceTool } from './render-surface';
import { reviewCanvasTool } from './review-canvas';
import { createSearchElementsTool, searchElementsTool } from './search-elements';
import { setPlanTool } from './set-plan';
import { tidyCanvasTool } from './tidy-canvas';
import { summarizeHistoryTool } from './summarize-history';
import { createToolRegistry } from './registry';
import { updateElementsTool } from './update-elements';

/**
 * 全部工具，按「先看（只读的几个）、再建、再改、后连、再整、最后删」的顺序排。
 * 顺序不影响模型怎么选（它看的是 description），但方便人读。
 */
export const ALL_TOOLS: readonly ToolDefinition<never, never>[] = [
  setPlanTool,
  renderSurfaceTool,
  searchElementsTool,
  reviewCanvasTool,
  summarizeHistoryTool,
  createElementsTool,
  updateElementsTool,
  connectElementsTool,
  arrangeElementsTool,
  tidyCanvasTool,
  deleteElementsTool,
] as unknown as readonly ToolDefinition<never, never>[];

/** 工具名清单。文档、测试、UI 的「能做什么」都从这里取。 */
export const TOOL_NAMES: readonly string[] = ALL_TOOLS.map((t) => t.name);

export interface DefaultToolRegistryOptions {
  /**
   * 换成别的检索器（界面注入了 embedder 时用它做「关键词 + 向量重排」）。
   * 不传就是关键词 + 同义词 —— 纯本地，不发请求。
   */
  retriever?: ElementRetriever;
}

/**
 * 建一个装好全部工具的注册表。每次调用都是独立的一份。
 *
 * `retriever` 只影响 `search_elements` 一个工具 —— 它是唯一「怎么找元素」
 * 是策略而不是逻辑的地方：别的工具都是「按 id 办事」，不检索。
 */
export function createDefaultToolRegistry(options: DefaultToolRegistryOptions = {}): ToolRegistry {
  const registry = createToolRegistry();
  for (const tool of ALL_TOOLS) {
    const chosen =
      tool.name === 'search_elements' && options.retriever !== undefined
        ? (createSearchElementsTool(options.retriever) as unknown as ToolDefinition<never, never>)
        : tool;
    // register<A, R> 是泛型方法，这里工具的真实 A/R 已经被擦掉了 —— 擦除点只此一处。
    registry.register(chosen as unknown as ToolDefinition);
  }
  return registry;
}

export { arrangeElementsTool } from './arrange-elements';
export { connectElementsTool } from './connect-elements';
export { createElementsTool } from './create-elements';
export { deleteElementsTool } from './delete-elements';
export { MAX_SEARCH_RESULTS, createSearchElementsTool } from './search-elements';
export { TIDY_TOOL_NAME, createTidyCanvasTool, tidyCanvasTool } from './tidy-canvas';
export {
  MAX_PLAN_STEPS,
  MAX_PLAN_STEP_CHARS,
  SET_PLAN_TOOL_NAME,
  createSetPlanTool,
  planStepsOf,
  setPlanTool,
} from './set-plan';
export { FINDING_KINDS, createReviewCanvasTool, reviewCanvasTool } from './review-canvas';
export { MAX_HISTORY_RESULTS, summarizeHistoryTool } from './summarize-history';
export { createToolRegistry } from './registry';
export { updateElementsTool } from './update-elements';
