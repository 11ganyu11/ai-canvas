/**
 * ToolRegistry —— 「加工具不改界面代码」的落点。
 *
 * 设计要点：
 *   1. 注册期就把坏工具挡掉（空 name / 空 description / parameters 根不是 object）。
 *      这三样坏掉都不会在注册时报错，只会在模型调用时安静地不工作 —— 最难查的那种 bug。
 *   2. invoke 是唯一的执行入口，四条失败路径（没注册 / 校验不过 / execute 抛 / 用户取消）
 *      全部转成 ok:false 的 ToolResult。界面上永远不会有未捕获异常。
 *   3. toModelSpec 只吐三个字段。validate / execute 是函数，绝不能进模型上下文。
 */
import {
  fail,
  failFromError,
  type JsonSchema,
  type ToolCall,
  type ToolContext,
  type ToolDefinition,
  type ToolRegistry,
  type ToolResult,
  type ValidationResult,
} from '../protocol';

function assertRegistrable(def: ToolDefinition): void {
  if (typeof def.name !== 'string' || def.name === '') {
    throw new Error('工具必须有非空的 name');
  }
  if (typeof def.description !== 'string' || def.description === '') {
    throw new Error(`工具「${def.name}」必须有 description —— 它是写给模型看的，没有它模型不会用这个工具`);
  }
  if (def.parameters?.type !== 'object') {
    throw new Error(`工具「${def.name}」的 parameters 根类型必须是 object（所有模型供应商都这么要求）`);
  }
}

export function createToolRegistry(): ToolRegistry {
  const tools = new Map<string, ToolDefinition>();

  function available(): string {
    const names = [...tools.keys()];
    return names.length > 0 ? names.join('、') : '（一个都没有注册）';
  }

  return {
    register<A, R>(def: ToolDefinition<A, R>): void {
      assertRegistrable(def);
      if (tools.has(def.name)) {
        throw new Error(
          `工具名「${def.name}」已经注册过了。重名会让先注册的那个永远不生效，所以直接报错。`,
        );
      }
      // A / R 只存在于实现内部，注册表统一按擦除类型存。读写两侧都在下面各自收窄。
      tools.set(def.name, def as unknown as ToolDefinition);
    },

    unregister(name: string): void {
      tools.delete(name); // 幂等：删不存在的名字不报错
    },

    get(name: string): ToolDefinition | undefined {
      return tools.get(name);
    },

    list(): ToolDefinition[] {
      return [...tools.values()]; // 副本：外面 push/splice 动不了注册表
    },

    toModelSpec(): Array<{ name: string; description: string; parameters: JsonSchema }> {
      return [...tools.values()].map((def) => ({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
      }));
    },

    async invoke(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
      const started = Date.now();
      const elapsed = (): number => Date.now() - started;

      // 用户点了取消：最优先，什么都不做。
      if (ctx.signal?.aborted) {
        return { ...fail('ABORTED', '本次调用已被用户取消。'), durationMs: elapsed() };
      }

      const def = tools.get(call.name);
      if (!def) {
        return {
          ...fail('TOOL_NOT_FOUND', `没有名为「${call.name}」的工具。当前可用：${available()}。`),
          durationMs: elapsed(),
        };
      }

      // ---- 校验。失败就不执行 —— 非法的参数绝不能碰到画布。 ----
      let validated: ValidationResult<unknown>;
      try {
        validated = def.validate(call.arguments, ctx) as ValidationResult<unknown>;
      } catch (err) {
        return { ...failFromError(err), durationMs: elapsed() };
      }

      if (!validated.ok) {
        const detail = validated.errors.map((e) => `${e.path}：${e.message}`).join('；');
        // 第一条带 code 的错误说了算 —— 具体原因（EMPTY_TEXT / OUT_OF_BOUNDS …）
        // 比笼统的 VALIDATION_FAILED 有用，界面和模型都能直接分支。
        const code = validated.errors.find((e) => e.code !== undefined)?.code ?? 'VALIDATION_FAILED';
        return {
          ...fail(code, `参数不合法 —— ${detail}。请修正后重新调用。`, validated.errors),
          durationMs: elapsed(),
        };
      }

      // ---- 执行。任何抛出都在这里被接住。 ----
      try {
        const result = await def.execute(validated.value, ctx);
        return { ...result, durationMs: elapsed() };
      } catch (err) {
        return { ...failFromError(err), durationMs: elapsed() };
      }
    },
  };
}
