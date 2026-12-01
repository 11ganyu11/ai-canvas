/**
 * connect_elements 工具的行为契约。
 *
 * 它跟 create_elements 里「type: connector」的区别是：**连的必须是已经存在的东西**。
 * 这个工具的校验层要接住模型最容易犯的那个错 —— 把连线连到另一条连线上。
 * 那个错误在数据层是**静默的**：`endpointPoint()` 遇到连线目标会返回 (0,0)，
 * 于是画布左上角出现一条飞到角落的鬼影线，没有任何报错。
 * 所以这里必须提前拒掉，而且要说清「连线只能连到形状 / 便签 / 文本上」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasDoc, CanvasStoreApi } from '../../types/canvas';
import { MAX_CONNECT_ELEMENTS, connectElementsTool } from './connect-elements';
import { createToolRegistry } from './registry';
import type { ToolContext, ToolError, ToolResult, ValidationIssue, ValidationResult } from '../protocol';

/* ------------------------------------------------------------ 测试基建 ---- */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const FROZEN = new Date('2026-01-01T00:00:00.000Z');

function fixtureStore(): CanvasStoreApi {
  const doc = JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
  return createCanvasStore({ doc });
}

function makeCtx(canvas: CanvasStoreApi): ToolContext {
  return { canvas, actor: 'agent:mock', now: () => FROZEN };
}

function errorsOf(args: unknown, canvas: CanvasStoreApi = fixtureStore()): ValidationIssue[] {
  const v: ValidationResult<unknown> = connectElementsTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

function passed(args: unknown, canvas: CanvasStoreApi = fixtureStore()): boolean {
  return connectElementsTool.validate(args, makeCtx(canvas)).ok;
}

async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(connectElementsTool);
  return reg.invoke({ id: 'call-1', name: 'connect_elements', arguments: args }, makeCtx(canvas));
}

function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，但它成功了：${JSON.stringify(r.data)}`);
  return r.error;
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

const conn = (from: string, to: string, extra: Record<string, unknown> = {}) => ({
  from: { id: from },
  to: { id: to },
  ...extra,
});

function connectors(store: CanvasStoreApi) {
  return store.listElements().filter((el) => el.type === 'connector');
}

/* ============================================================ 入参校验 ==== */

describe('connect_elements · 入参校验', () => {
  it('不是对象 → 报错', () => {
    expect(errorsOf('s1 → s3')[0]!.path).toBe('connections');
  });

  it('缺 connections → 报错', () => {
    expect(errorsOf({})[0]!.path).toBe('connections');
  });

  it('connections 不是数组 → 报错', () => {
    expect(errorsOf({ connections: {} })[0]!.message).toContain('数组');
  });

  it('connections 是空数组 → 报错', () => {
    expect(errorsOf({ connections: [] })[0]!.message).toContain('至少');
  });

  it(`超过 ${MAX_CONNECT_ELEMENTS} 条 → LIMIT_EXCEEDED`, () => {
    const many = Array.from({ length: MAX_CONNECT_ELEMENTS + 1 }, () => conn('s1', 's3'));
    expect(errorsOf({ connections: many })[0]!.code).toBe('LIMIT_EXCEEDED');
  });

  it('某一条不是对象 → path 指到那条', () => {
    expect(errorsOf({ connections: [conn('s1', 's3'), 7] }).map((e) => e.path)).toContain('connections[1]');
  });

  it('缺 from → path 是 connections[0].from', () => {
    expect(errorsOf({ connections: [{ to: { id: 's3' } }] })[0]!.path).toBe('connections[0].from');
  });

  it('缺 to → path 是 connections[0].to', () => {
    expect(errorsOf({ connections: [{ from: { id: 's1' } }] })[0]!.path).toBe('connections[0].to');
  });

  it('from 不是对象 → 报错', () => {
    expect(errorsOf({ connections: [{ from: 's1', to: { id: 's3' } }] })[0]!.path).toBe('connections[0].from');
  });

  it('from.id 是空字符串 → 报错', () => {
    expect(errorsOf({ connections: [{ from: { id: '  ' }, to: { id: 's3' } }] })[0]!.path).toBe('connections[0].from.id');
  });

  it('from.id 不存在 → ELEMENT_NOT_FOUND', () => {
    const errors = errorsOf({ connections: [conn('ghost', 's3')] });
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
    expect(errors[0]!.message).toContain('ghost');
  });

  it('to.id 不存在 → ELEMENT_NOT_FOUND', () => {
    const errors = errorsOf({ connections: [conn('s1', 'phantom')] });
    expect(errors[0]!.code).toBe('ELEMENT_NOT_FOUND');
    expect(errors[0]!.message).toContain('phantom');
  });

  it('from 指向一条连线 → CYCLE_DETECTED，并说清连线只能连到形状/便签/文本', () => {
    const errors = errorsOf({ connections: [conn('c1', 's3')] });
    expect(errors[0]!.code).toBe('CYCLE_DETECTED');
    expect(errors[0]!.message).toContain('c1');
    expect(errors[0]!.message).toMatch(/连线不能连到/);
    expect(errors[0]!.message).toContain('形状');
  });

  it('to 指向一条连线 → CYCLE_DETECTED', () => {
    const errors = errorsOf({ connections: [conn('s3', 'c2')] });
    expect(errors[0]!.code).toBe('CYCLE_DETECTED');
    expect(errors[0]!.message).toContain('c2');
  });

  it('把一个元素连到它自己 → 报错', () => {
    const errors = errorsOf({ connections: [conn('s1', 's1')] });
    expect(errors[0]!.message).toMatch(/自己/);
  });

  it('同一对元素连两次 → 报错（重复的线没有意义）', () => {
    const errors = errorsOf({ connections: [conn('s1', 's3'), conn('s1', 's3')] });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.path).toBe('connections[1]');
  });

  it('反向连一次（s1→s3 和 s3→s1）是合法的 —— 流程图里来回都要走', () => {
    expect(passed({ connections: [conn('s1', 's3'), conn('s3', 's1')] })).toBe(true);
  });

  it('anchor 写成不认识的值 → 报错并列出可用的', () => {
    const errors = errorsOf({
      connections: [{ from: { id: 's1', anchor: 'middle' }, to: { id: 's3' } }],
    });
    expect(errors[0]!.message).toContain('middle');
    expect(errors[0]!.message).toContain('auto');
  });

  it('routing 写成不认识的值 → 报错', () => {
    expect(errorsOf({ connections: [conn('s1', 's3', { routing: 'zigzag' })] })[0]!.message).toContain('zigzag');
  });

  it('label 不是字符串 → 报错', () => {
    expect(errorsOf({ connections: [conn('s1', 's3', { label: 42 })] })[0]!.path).toBe('connections[0].label');
  });

  it('label 是空字符串 → 合法（没标签的连线很常见）', () => {
    expect(passed({ connections: [conn('s1', 's3', { label: '' })] })).toBe(true);
  });

  it('一条合法的连线 → 通过', () => {
    expect(passed({ connections: [conn('s1', 's3')] })).toBe(true);
  });
});

/* ================================================================ 执行 ==== */

describe('connect_elements · 执行', () => {
  it('连两个形状 → 画布上真的多了一条线', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { connections: [conn('s1', 's3')] }));

    expect(store.listElements()).toHaveLength(8);
    expect(r.data).toMatchObject({ count: 1 });

    const created = (r.data as { created: Array<{ id: string }> }).created;
    expect(created).toHaveLength(1);

    const line = store.getElement(created[0]!.id);
    if (line?.type !== 'connector') throw new Error('建出来的不是连线');
    expect(line.from).toMatchObject({ kind: 'element', elementId: 's1' });
    expect(line.to).toMatchObject({ kind: 'element', elementId: 's3' });
  });

  it('带上 label 落进数据；模型就算写了 routing 也按直线画', async () => {
    const store = fixtureStore();
    const r = expectOk(
      await call(store, { connections: [conn('s1', 's3', { label: '直接进', routing: 'curve' })] }),
    );

    const id = (r.data as { created: Array<{ id: string }> }).created[0]!.id;
    const line = store.getElement(id);
    if (line?.type !== 'connector') throw new Error('建出来的不是连线');
    expect(line.label).toBe('直接进');
    // 2026-12-01：新画的线统一直线，routing 参数只为兼容旧调用保留。
    expect(line.routing).toBe('straight');
  });

  it('AI 连的线和手动画的线，存下来的形状一模一样', async () => {
    const mine = fixtureStore();
    const r = expectOk(await call(mine, { connections: [conn('s1', 's3')] }));
    const byTool = mine.getElement((r.data as { created: Array<{ id: string }> }).created[0]!.id);

    // 手动路径：App 里就是拿两端 id 直接调 createElements，不写 label / routing / style。
    mine.createElements([{ type: 'connector', from: { id: 's1' }, to: { id: 's3' } }], 'user');
    const byHand = mine.listElements().filter((el) => el.type === 'connector').at(-1);

    const shape = (el: typeof byTool): Record<string, unknown> | undefined => {
      if (el === undefined) return undefined;
      // id 与两个端点的 id 必然不同，其余字段必须一致。
      const { id: _id, ...rest } = el as unknown as Record<string, unknown> & { id: string };
      const strip = (end: unknown): unknown =>
        typeof end === 'object' && end !== null ? { ...(end as Record<string, unknown>), id: undefined } : end;
      return { ...rest, from: strip(rest['from']), to: strip(rest['to']), z: 0, meta: undefined };
    };
    expect(shape(byTool)).toEqual(shape(byHand));
  });

  it('指定 anchor → 落到端点上', async () => {
    const store = fixtureStore();
    const r = expectOk(
      await call(store, {
        connections: [{ from: { id: 's1', anchor: 'right' }, to: { id: 's3', anchor: 'left' } }],
      }),
    );

    const id = (r.data as { created: Array<{ id: string }> }).created[0]!.id;
    const line = store.getElement(id);
    if (line?.type !== 'connector') throw new Error('建出来的不是连线');
    expect(line.from).toMatchObject({ anchor: 'right' });
    expect(line.to).toMatchObject({ anchor: 'left' });
  });

  it('一批连三条 → 建三条，patch 的 op 全是 add', async () => {
    const store = fixtureStore();
    const r = expectOk(
      await call(store, {
        connections: [conn('s1', 's3'), conn('s3', 'n1'), conn('n1', 't1')],
      }),
    );

    expect(r.patch!.ops).toHaveLength(3);
    expect(r.patch!.ops.every((op) => op.kind === 'add')).toBe(true);
    expect(connectors(store)).toHaveLength(5); // 原来的 2 条 + 新的 3 条
  });

  it('有一条不合法 → 一条都不许建', async () => {
    const store = fixtureStore();
    const r = await call(store, { connections: [conn('s1', 's3'), conn('c1', 's3')] });

    expect(expectFail(r).code).toBe('CYCLE_DETECTED');
    expect(store.listElements()).toHaveLength(7);
    expect(r.patch).toBeNull();
  });

  it('撤销能把新连的线全部收回去', async () => {
    const store = fixtureStore();
    expectOk(await call(store, { connections: [conn('s1', 's3')] }));
    expect(store.listElements()).toHaveLength(8);

    store.undo();
    expect(store.listElements()).toHaveLength(7);
  });

  it('message 是人话，说了连了谁和谁', async () => {
    const store = fixtureStore();
    const r = expectOk(await call(store, { connections: [conn('s1', 's3')] }));

    expect(r.message).toContain('s1');
    expect(r.message).toContain('s3');
    expect(r.message).toMatch(/连|连接|连线/);
  });

  it('patch 的 source 是 agent', async () => {
    const store = fixtureStore();
    expect(expectOk(await call(store, { connections: [conn('s1', 's3')] })).patch!.source).toBe('agent');
  });
});

/* ============================================================== 元数据 ==== */

describe('connect_elements · 元数据', () => {
  it('名字、标题、描述都在', () => {
    expect(connectElementsTool.name).toBe('connect_elements');
    expect(connectElementsTool.title.length).toBeGreaterThan(0);
    expect(connectElementsTool.description.length).toBeGreaterThan(20);
  });

  it('风险是 low，不需要二次确认', () => {
    expect(connectElementsTool.risk).toBe('low');
    expect(connectElementsTool.requiresConfirmation).toBe(false);
  });

  it('描述里说清「连的必须是已经存在的元素」', () => {
    expect(connectElementsTool.description).toMatch(/已经存在|已有的|已有/);
  });

  it('描述里说清「连线不能连到另一条连线上」', () => {
    expect(connectElementsTool.description).toContain('连线');
    expect(connectElementsTool.description).toMatch(/不能连到/);
  });

  it('connections 是必填，且是数组', () => {
    const params = connectElementsTool.parameters;
    expect(params.required).toEqual(['connections']);
    expect(params.properties.connections).toMatchObject({ type: 'array' });
    expect(params.properties.connections!.description).toBeTruthy();
  });
});

describe('connect_elements · 这条线有没有方向', () => {
  function connectorOf(store: CanvasStoreApi) {
    return store.listElements().find((el) => el.type === 'connector' && el.id.startsWith('c-new')) ??
      store.listElements().filter((el) => el.type === 'connector').at(-1);
  }

  it('不写 arrow 就是单箭头 —— 流程图缺省必须有方向', async () => {
    const store = fixtureStore();
    const r = await call(store, { connections: [{ from: { id: 's3' }, to: { id: 'n1' } }] });
    expect(r.ok).toBe(true);
    expect(connectorOf(store)?.style?.arrowEnd).not.toBe(false);
  });

  it("arrow: 'none' 就真的不画箭头，起点箭头也一起清掉", async () => {
    const store = fixtureStore();
    const r = await call(store, {
      connections: [{ from: { id: 's3' }, to: { id: 'n1' }, arrow: 'none' }],
    });
    expect(r.ok).toBe(true);
    expect(connectorOf(store)?.style?.arrowEnd).toBe(false);
    expect(connectorOf(store)?.style?.arrowStart).not.toBe(true);
  });

  it("arrow: 'both' 两头都画", async () => {
    const store = fixtureStore();
    await call(store, {
      connections: [{ from: { id: 's3' }, to: { id: 'n1' }, arrow: 'both' }],
    });
    expect(connectorOf(store)?.style?.arrowEnd).not.toBe(false);
    expect(connectorOf(store)?.style?.arrowStart).toBe(true);
  });

  it('不认识的 arrow 报 VALIDATION_FAILED，并说清三种模式各是什么意思', () => {
    const errors = errorsOf({
      connections: [{ from: { id: 's3' }, to: { id: 'n1' }, arrow: 'dashed' }],
    });
    expect(errors[0]!.path).toBe('connections[0].arrow');
    expect(errors[0]!.message).toContain('end');
    expect(errors[0]!.message).toContain('none');
    expect(errors[0]!.message).toMatch(/流程图|先后/);
  });
});
