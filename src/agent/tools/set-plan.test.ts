import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import { createEmptyDoc } from '../../types/canvas';
import { ok } from '../protocol';
import {
  MAX_PLAN_STEPS,
  MAX_PLAN_STEP_CHARS,
  SET_PLAN_TOOL_NAME,
  createSetPlanTool,
  planStepsOf,
} from './set-plan';

function ctx() {
  const store = createCanvasStore({ doc: createEmptyDoc('d', '测试') });
  return { canvas: store, actor: 'agent:local' as const, now: () => new Date('2026-01-01T00:00:00.000Z') };
}

describe('set_plan · 先说要怎么做，再动手', () => {
  it('名字和风险等级', () => {
    const tool = createSetPlanTool();
    expect(tool.name).toBe(SET_PLAN_TOOL_NAME);
    expect(tool.risk).toBe('low');
    expect(tool.requiresConfirmation).toBe(false);
  });

  it('描述里说清「只看不改」和什么时候该用', () => {
    const tool = createSetPlanTool();
    expect(tool.description).toMatch(/不会改|不改|只读/);
    expect(tool.description).toMatch(/三步|三(个|次)/);
  });

  it('参数：一个字符串数组，必填', () => {
    const tool = createSetPlanTool();
    expect(tool.parameters.required).toEqual(['steps']);
    const steps = tool.parameters.properties.steps!;
    expect(steps.type).toBe('array');
    expect(steps.items?.type).toBe('string');
  });

  it('正常情况：通过校验，步骤原样返回', async () => {
    const tool = createSetPlanTool();
    const v = tool.validate({ steps: ['先看看画布', '建三个框'] }, ctx());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.value.steps).toEqual(['先看看画布', '建三个框']);
  });

  it('空数组、非数组、空字符串都不收', () => {
    const tool = createSetPlanTool();
    expect(tool.validate({ steps: [] }, ctx()).ok).toBe(false);
    expect(tool.validate({ steps: '先看看' }, ctx()).ok).toBe(false);
    expect(tool.validate({ steps: ['  '] }, ctx()).ok).toBe(false);
    expect(tool.validate({}, ctx()).ok).toBe(false);
  });

  it(`一步最多 ${MAX_PLAN_STEP_CHARS} 字，超过直接说清（不是默默截断）`, () => {
    const tool = createSetPlanTool();
    const v = tool.validate({ steps: ['看'.repeat(MAX_PLAN_STEP_CHARS + 1), '第二句'] }, ctx());
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors[0]!.path).toBe('steps[0]');
    expect(v.errors[0]!.message).toContain(String(MAX_PLAN_STEP_CHARS));
  });

  it(`最多 ${MAX_PLAN_STEPS} 步`, () => {
    const tool = createSetPlanTool();
    const many = Array.from({ length: MAX_PLAN_STEPS + 1 }, (_, i) => `第 ${i} 步`);
    const v = tool.validate({ steps: many }, ctx());
    expect(v.ok).toBe(false);
  });

  it('执行：不进撤销栈、不改画布，返回一条给用户看的话', async () => {
    const tool = createSetPlanTool();
    const c = ctx();
    const before = JSON.stringify(c.canvas.getDoc());
    const v = tool.validate({ steps: ['先体检', '再整理'] }, c);
    if (!v.ok) throw new Error('should pass');
    const r = await tool.execute(v.value, c);
    expect(r.ok).toBe(true);
    expect(r.patch).toBeNull();
    expect(r.message).toContain('先体检');
    expect(JSON.stringify(c.canvas.getDoc())).toBe(before);
    expect(c.canvas.getHistory()).toHaveLength(0);
  });
});

describe('planStepsOf · 把工具结果变成界面上的计划', () => {
  it('正常数据：id 稳定、状态都是 pending', () => {
    const steps = planStepsOf(ok({ steps: ['先看', '再改'] }, null, ''));
    expect(steps.map((s) => s.text)).toEqual(['先看', '再改']);
    expect(steps.every((s) => s.status === 'pending')).toBe(true);
    expect(steps.map((s) => s.id)).toEqual(['plan-1', 'plan-2']);
  });

  it('数据形状不对时给空数组，不抛', () => {
    expect(planStepsOf(ok({}, null, ''))).toEqual([]);
    expect(planStepsOf(ok({ steps: [1, 2] }, null, ''))).toEqual([]);
    expect(planStepsOf(null)).toEqual([]);
    expect(planStepsOf(undefined)).toEqual([]);
  });
});
