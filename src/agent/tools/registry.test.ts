/**
 * ToolRegistry 的行为契约。
 *
 * 这是「加工具不改界面代码」的地基：工具只在这里注册一次，界面和 Runtime 都只认
 * name / description / parameters。所以这里要钉死的是**兜底**：
 *   - 未注册的工具、校验不过、execute 抛异常、用户取消 —— 四件事都不许冒泡到界面，
 *     一律变成 ok:false 的 ToolResult，让界面能渲染、让模型能读到原因并自我修正。
 */
import { describe, expect, it } from 'vitest';
import { CanvasStoreError } from '../../types/canvas';
import { createCanvasStore } from '../../canvas/store';
import { ok, TOOL_ERROR_CODES, type ToolContext, type ToolDefinition, type ToolError, type ToolResult } from '../protocol';
import { createToolRegistry } from './registry';

/* ------------------------------------------------------------ 测试基建 ---- */

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    canvas: createCanvasStore(),
    actor: 'agent:mock',
    now: () => new Date('2026-11-15T10:00:00.000Z'),
    ...over,
  };
}

/** 一个最小可用的工具。只关心 registry 的行为，不关心工具做什么。 */
function tool(over: Partial<ToolDefinition> = {}): ToolDefinition {
  return {
    name: 'echo',
    title: '回声',
    description: '把参数原样返回。',
    parameters: { type: 'object', properties: { text: { type: 'string' } } },
    risk: 'low',
    requiresConfirmation: false,
    validate: (args) => ({ ok: true, value: args }),
    execute: async (args) => ok(args, null, 'ok'),
    ...over,
  };
}

const CALL = { id: 'call-1', name: 'echo', arguments: { text: 'hi' } };

/** 断言失败并拿回 error。直接读 r.error 会被 tsc 拦下（联合类型没收窄）。 */
function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，实际成功了：${r.message}`);
  return r.error;
}

function expectOk<T>(r: ToolResult<T>) {
  if (!r.ok) throw new Error(`期望成功，实际失败了：${r.error.code} ${r.error.message}`);
  return r;
}

/* ======================================================== 注册与查找 ==== */

describe('createToolRegistry · 注册与查找', () => {
  it('注册之后能按名字拿到', () => {
    const reg = createToolRegistry();
    reg.register(tool());
    expect(reg.get('echo')?.title).toBe('回声');
  });

  it('没注册过的名字 get 返回 undefined，不抛', () => {
    const reg = createToolRegistry();
    expect(reg.get('不存在')).toBeUndefined();
  });

  it('重名注册直接抛错 —— 静默覆盖会让一个工具永远不生效还不报错', () => {
    const reg = createToolRegistry();
    reg.register(tool());
    expect(() => reg.register(tool({ title: '另一个回声' }))).toThrow(/echo/);
    expect(reg.get('echo')?.title).toBe('回声'); // 原来的没被顶掉
  });

  it('unregister 之后拿不到了', () => {
    const reg = createToolRegistry();
    reg.register(tool());
    reg.unregister('echo');
    expect(reg.get('echo')).toBeUndefined();
  });

  it('unregister 一个不存在的名字是幂等的，不抛（和 store 的 remove 容错一致）', () => {
    const reg = createToolRegistry();
    expect(() => reg.unregister('根本没有')).not.toThrow();
  });

  it('list() 按注册顺序返回', () => {
    const reg = createToolRegistry();
    reg.register(tool({ name: 'a', title: 'A' }));
    reg.register(tool({ name: 'b', title: 'B' }));
    reg.register(tool({ name: 'c', title: 'C' }));
    expect(reg.list().map((t) => t.name)).toEqual(['a', 'b', 'c']);
  });

  it('list() 给的是副本，外面改不动注册表', () => {
    const reg = createToolRegistry();
    reg.register(tool());
    const copy = reg.list();
    copy.length = 0;
    expect(reg.list()).toHaveLength(1);
  });

  it('两个 registry 互不干扰', () => {
    const a = createToolRegistry();
    const b = createToolRegistry();
    a.register(tool());
    expect(b.get('echo')).toBeUndefined();
  });

  it('注册 name 为空的工具 → 抛错（否则它永远调不到，还不报错）', () => {
    const reg = createToolRegistry();
    expect(() => reg.register(tool({ name: '' }))).toThrow();
    expect(reg.list()).toHaveLength(0);
  });

  it('注册 parameters 根不是 object 的工具 → 抛错（所有供应商都要求根是 object）', () => {
    const reg = createToolRegistry();
    expect(() =>
      reg.register(tool({ parameters: { type: 'array' } as unknown as ToolDefinition['parameters'] })),
    ).toThrow();
    expect(reg.list()).toHaveLength(0);
  });

  it('注册缺 description 的工具 → 抛错（描述是给模型看的，没有它模型不会用）', () => {
    const reg = createToolRegistry();
    expect(() => reg.register(tool({ description: '' }))).toThrow();
    expect(reg.list()).toHaveLength(0);
  });
});

/* ==================================================== 发给模型的规格 ==== */

describe('createToolRegistry · toModelSpec', () => {
  it('只产出 name / description / parameters 三个字段', () => {
    const reg = createToolRegistry();
    reg.register(tool());
    const [spec] = reg.toModelSpec();
    expect(Object.keys(spec!).sort()).toEqual(['description', 'name', 'parameters']);
  });

  it('name / description / parameters 原样带出', () => {
    const reg = createToolRegistry();
    const parameters = { type: 'object' as const, properties: { text: { type: 'string' as const } } };
    reg.register(tool({ name: 'make', description: '创建东西', parameters }));
    expect(reg.toModelSpec()).toEqual([{ name: 'make', description: '创建东西', parameters }]);
  });

  it('顺序和 list() 一致（模型看到多个工具时顺序稳定，提示词才好缓存）', () => {
    const reg = createToolRegistry();
    reg.register(tool({ name: 'a', title: 'A' }));
    reg.register(tool({ name: 'b', title: 'B' }));
    expect(reg.toModelSpec().map((s) => s.name)).toEqual(reg.list().map((t) => t.name));
  });

  it('空注册表产出空数组', () => {
    expect(createToolRegistry().toModelSpec()).toEqual([]);
  });
});

/* ========================================================== 校验分层 ==== */

describe('createToolRegistry · invoke 的校验', () => {
  it('调用未注册的工具 → TOOL_NOT_FOUND，不抛', async () => {
    const reg = createToolRegistry();
    const result = await reg.invoke({ id: 'c', name: '没这个工具', arguments: {} }, ctx());
    expect(expectFail(result).code).toBe('TOOL_NOT_FOUND');
  });

  it('校验不过时 execute 一次都不许跑 —— 否则非法参数真的会改画布', async () => {
    const reg = createToolRegistry();
    let executed = 0;
    reg.register(
      tool({
        validate: () => ({ ok: false, errors: [{ path: 'text', message: '不能为空' }] }),
        execute: async () => {
          executed += 1;
          return ok(null, null, '不该到这里');
        },
      }),
    );
    expect(expectFail(await reg.invoke(CALL, ctx())).code).toBe('VALIDATION_FAILED');
    expect(executed).toBe(0);
  });

  it('校验失败的 message 要带上每一条 path 和原因 —— 模型得照着它改参数', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        validate: () => ({
          ok: false,
          errors: [
            { path: 'elements[0].text', message: '不能为空' },
            { path: 'elements[2].x', message: '必须是有限数字' },
          ],
        }),
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.message).toContain('elements[0].text');
    expect(err.message).toContain('不能为空');
    expect(err.message).toContain('elements[2].x');
    expect(err.message).toContain('必须是有限数字');
  });

  it('校验失败的 details 里带着原始 errors，界面能逐条渲染', async () => {
    const reg = createToolRegistry();
    const errors = [{ path: 'text', message: '不能为空' }];
    reg.register(tool({ validate: () => ({ ok: false, errors }) }));
    expect(expectFail(await reg.invoke(CALL, ctx())).details).toEqual(errors);
  });

  it('validate 自己抛异常也不许冒泡', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        validate: () => {
          throw new Error('校验器自己炸了');
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toContain('校验器自己炸了');
  });
});

/* ======================================================== 执行与兜底 ==== */

describe('createToolRegistry · invoke 的执行', () => {
  it('成功时把 data / patch / message 原样带出，并填上 durationMs', async () => {
    const reg = createToolRegistry();
    reg.register(tool({ execute: async () => ok({ echoed: 'hi' }, null, '回声完成') }));
    const r = expectOk(await reg.invoke(CALL, ctx()));
    expect(r.data).toEqual({ echoed: 'hi' });
    expect(r.patch).toBeNull();
    expect(r.message).toBe('回声完成');
    expect(typeof r.durationMs).toBe('number');
    expect(r.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('校验后的值（不是原始 arguments）才进 execute', async () => {
    const reg = createToolRegistry();
    let seen: unknown = null;
    reg.register(
      tool({
        validate: () => ({ ok: true, value: { text: '被规范化过' } }),
        execute: async (args) => {
          seen = args;
          return ok(null, null, 'ok');
        },
      }),
    );
    await reg.invoke({ ...CALL, arguments: { text: '  原始带空格  ' } }, ctx());
    expect(seen).toEqual({ text: '被规范化过' });
  });

  it('execute 抛普通异常 → INTERNAL，绝不冒泡', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async () => {
          throw new Error('里面有东西炸了');
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toContain('里面有东西炸了');
  });

  it('execute 里 store 抛的 CanvasStoreError → 映射成同名 code，信息不丢', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async (_args, c) => {
          // 真调 store，让它自己抛 —— 不是造一个假错误对象
          c.canvas.updateElements([{ id: '根本没有这个元素', patch: { x: 1 } }]);
          return ok(null, null, '不该到这里');
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('ELEMENT_NOT_FOUND');
    expect(err.message).toContain('根本没有这个元素');
  });

  it('execute 抛的东西不是 Error（比如字符串）也要兜住', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async () => {
          throw '就是一句话';
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toContain('就是一句话');
  });

  it('signal 已经 abort → ABORTED，且 execute 没跑', async () => {
    const reg = createToolRegistry();
    let executed = 0;
    reg.register(
      tool({
        execute: async () => {
          executed += 1;
          return ok(null, null, 'ok');
        },
      }),
    );
    const controller = new AbortController();
    controller.abort();
    const err = expectFail(await reg.invoke(CALL, { ...ctx(), signal: controller.signal }));
    expect(err.code).toBe('ABORTED');
    expect(executed).toBe(0);
  });

  it('ctx 里的 canvas 真的传进了 execute（工具确实能改画布）', async () => {
    const reg = createToolRegistry();
    const canvas = createCanvasStore();
    let touched = false;
    reg.register(
      tool({
        execute: async (_args, c) => {
          c.canvas.createElements([{ type: 'note', x: 0, y: 0 }]);
          touched = true;
          return ok(null, null, 'ok');
        },
      }),
    );
    await reg.invoke(CALL, ctx({ canvas }));
    expect(touched).toBe(true);
    expect(canvas.listElements()).toHaveLength(1);
  });

  it('CanvasStoreError 是能被识别的类型（failFromError 依赖它）', () => {
    try {
      createCanvasStore().updateElements([{ id: 'x', patch: { x: 1 } }]);
    } catch (err) {
      expect(err).toBeInstanceOf(CanvasStoreError);
    }
  });

  it('store 的 CYCLE_DETECTED 要无损传给模型，不能被压成 INTERNAL', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async (_args, c) => {
          c.canvas.createElements([
            { ref: 'c0', type: 'connector', from: { x: 0, y: 0 }, to: { x: 10, y: 10 } },
            { type: 'connector', from: { ref: 'c0' }, to: { x: 20, y: 20 } },
          ]);
          return ok(null, null, '不该到这里');
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('CYCLE_DETECTED');
    expect(err.message).toContain('c0');
  });

  it('store 的 UNRESOLVED_REF 也要无损传出去', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async (_args, c) => {
          c.canvas.createElements([{ type: 'shape', x: 0, y: 0, relativeTo: { ref: '没有这个ref' } }]);
          return ok(null, null, '不该到这里');
        },
      }),
    );
    expect(expectFail(await reg.invoke(CALL, ctx())).code).toBe('UNRESOLVED_REF');
  });

  it('带假 code 的异常不能冒充工具错误码（以前这里是盲 cast）', async () => {
    const reg = createToolRegistry();
    reg.register(
      tool({
        execute: async () => {
          const fake = new Error('我是一个假的画布错误');
          (fake as unknown as { code: string }).code = 'NOT_A_REAL_CODE';
          throw fake;
        },
      }),
    );
    const err = expectFail(await reg.invoke(CALL, ctx()));
    expect(err.code).toBe('INTERNAL');
    expect(err.message).toBe('我是一个假的画布错误');
  });

  it('TOOL_ERROR_CODES 清单和 ToolErrorCode 类型没脱节', () => {
    // 类型层面由 `as const satisfies readonly ToolErrorCode[]` 保证；
    // 这里再确认运行时清单本身可用、无重复。
    expect(new Set(TOOL_ERROR_CODES).size).toBe(TOOL_ERROR_CODES.length);
    expect(TOOL_ERROR_CODES).toContain('CYCLE_DETECTED');
    expect(TOOL_ERROR_CODES).toContain('UNRESOLVED_REF');
  });
});
