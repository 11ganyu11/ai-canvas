import { ok, type PlanStep, type ToolDefinition, type ToolResult } from '../protocol';

/**
 * 让模型在动手之前，先把「打算分几步做」写成一份计划。
 *
 * 为什么需要一个工具，而不是让它随口说一句：
 * 系统提示词里说的「先用一句话说明你打算怎么做」是**散文**，界面没法把它
 * 从正文里稳定地摘出来（流式吐字、Markdown 列表、加粗混着来，解析必然脆）。
 * 一个 `set_plan` 工具调用是**结构化**的：几段文字进来，界面就能画成带勾选的清单，
 * 用户在执行前一眼看清它准备干几步、要不要拦下来。
 *
 * 三条设计约束：
 * ①`patch` 恒为 `null` —— 它一个字都不会画到画布上，所以不需要审批；
 * ②**没计划不是错误**：一句话就能做完的事（「画一个框」）不该被逼着先排计划，
 *   所以提示词里写的是「三步以上才用」，而不是「每次都必须调用」；
 * ③**步数写死上限** —— 「计划」一旦长到十几条就不是计划，是任务清单，
 *   在侧栏里显示出来只是噪音。
 */
export const SET_PLAN_TOOL_NAME = 'set_plan';
export const MAX_PLAN_STEPS = 8;
export const MAX_PLAN_STEP_CHARS = 80;

export interface SetPlanArgs {
  steps: string[];
}

export interface SetPlanData {
  steps: string[];
}

/** 把 `set_plan` 的工具结果翻译成界面用的 `PlanStep[]`。数据不合法就给空数组。 */
export function planStepsOf(result: ToolResult<unknown> | undefined | null): PlanStep[] {
  if (result === undefined || result === null || !result.ok) return [];
  const data = result.data;
  if (data === null || typeof data !== 'object') return [];
  const raw = (data as { steps?: unknown }).steps;
  if (!Array.isArray(raw)) return [];
  const texts = raw.filter((step): step is string => typeof step === 'string' && step.trim() !== '');
  if (texts.length === 0) return [];
  return texts.map((text, index) => ({ id: `plan-${index + 1}`, text, status: 'pending' as const }));
}

export function createSetPlanTool(): ToolDefinition<SetPlanArgs, SetPlanData> {
  return {
    name: SET_PLAN_TOOL_NAME,
    title: '排一下计划',
    description:
      '动手之前，先把打算分几步写下来（每步一句短话）。**只看不改，不会动画布上的任何东西。** ' +
      '事情要三步以上才用；一句话就能做完的（画一个框、删一个元素、查一下）不要排计划，直接做。',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: `按执行顺序列出步骤，最多 ${MAX_PLAN_STEPS} 步，每步不超过 ${MAX_PLAN_STEP_CHARS} 字。`,
          items: { type: 'string', description: '一句话一步：动词开头，说清要做什么。' },
        },
      },
      required: ['steps'],
      additionalProperties: false,
    },
    risk: 'low',
    requiresConfirmation: false,

    validate(args, _ctx) {
      if (args === null || typeof args !== 'object' || Array.isArray(args)) {
        return {
          ok: false,
          errors: [{ path: 'arguments', message: '参数得是一个对象，形如 {"steps":["第一步","第二步"]}。' }],
        };
      }
      const raw = (args as { steps?: unknown }).steps;
      if (!Array.isArray(raw)) {
        return { ok: false, errors: [{ path: 'steps', message: 'steps 必须是一个字符串数组。' }] };
      }
      if (raw.length === 0) {
        return { ok: false, errors: [{ path: 'steps', message: 'steps 是空的 —— 没想好步骤就先别排计划，直接动手。' }] };
      }
      if (raw.length > MAX_PLAN_STEPS) {
        return {
          ok: false,
          errors: [
            {
              path: 'steps',
              message: `最多 ${MAX_PLAN_STEPS} 步（收到 ${raw.length} 步）。计划太长就变成任务清单了 —— 把「同一件事的几个动作」合成一条，或者先只写前三步。`,
            },
          ],
        };
      }
      const steps: string[] = [];
      for (let index = 0; index < raw.length; index += 1) {
        const step = raw[index];
        if (typeof step !== 'string') {
          return { ok: false, errors: [{ path: `steps[${index}]`, message: '这一步不是字符串。' }] };
        }
        const text = step.trim();
        if (text === '') {
          return { ok: false, errors: [{ path: `steps[${index}]`, message: '这一步是空的，删掉它或者写点内容。' }] };
        }
        if (text.length > MAX_PLAN_STEP_CHARS) {
          return {
            ok: false,
            errors: [
              {
                path: `steps[${index}]`,
                message: `这一步有 ${text.length} 字，最多 ${MAX_PLAN_STEP_CHARS} 字。计划是给别人扫一眼的，写短点。`,
              },
            ],
          };
        }
        steps.push(text);
      }
      return { ok: true, value: { steps } };
    },

    async execute(args) {
      return ok(
        { steps: args.steps },
        null,
        `计划：${args.steps.map((step, index) => `${index + 1}. ${step}`).join(' ')}`,
      );
    },
  };
}

export const setPlanTool = createSetPlanTool();
