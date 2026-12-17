import { describe, expect, it } from 'vitest';
import {
  describeStep,
  hiddenStepCount,
  shorten,
  summarizeRun,
  traceHeadline,
  traceStep,
  traceSteps,
} from './trace';
import type { ToolCallView, ToolResult } from '../agent/protocol';

function call(over: Partial<ToolCallView> = {}): ToolCallView {
  return {
    callId: 'call-1',
    name: 'create_elements',
    title: '创建元素',
    arguments: {},
    status: 'running',
    ...over,
  };
}

function succeeded(message: string): ToolResult<unknown> {
  return { ok: true, message, data: null, patch: null };
}

function failure(message: string): ToolResult<unknown> {
  return { ok: false, message, patch: null, error: { code: 'VALIDATION_FAILED', message } };
}

describe('traceSteps · Agent 执行轨迹那一列', () => {
  it('正在跑的这一步说「正在执行」并带上工具给的说明', () => {
    const step = traceStep(call({ status: 'running', preview: '正在创建 3 个元素' }));
    expect(step).toEqual({
      id: 'call-1',
      tag: 'create_elements',
      text: '正在执行：正在创建 3 个元素',
      state: 'running',
    });
  });

  it('成了就直接念工具的结果，不再说「完成了：完成了」', () => {
    const step = traceStep(call({ status: 'succeeded', result: succeeded('建好了 3 个元素。') }));
    expect(step.text).toBe('建好了 3 个元素。');
    expect(step.state).toBe('done');
  });

  it('没有结果消息时退回标题，不能留一行空白', () => {
    expect(describeStep(call({ status: 'succeeded' }))).toBe('完成了：创建元素');
  });

  it('等确认的那一步写着「等你确认」——它其实还没开始跑', () => {
    const step = traceStep(call({ status: 'pending_approval', preview: '要删 2 个元素' }));
    expect(step.state).toBe('waiting');
    expect(step.text).toContain('等你确认');
  });

  it('失败和拒绝分开说：一个是我错了，一个是你不要', () => {
    const failed = traceStep(call({ status: 'failed', result: failure('坐标不合法。') }));
    const rejected = traceStep(call({ status: 'rejected', title: '删除元素' }));
    expect(failed.text).toBe('坐标不合法。');
    expect(failed.state).toBe('failed');
    expect(rejected.text).toBe('你跳过了：删除元素');
    expect(rejected.state).toBe('skipped');
  });

  it('只留最后几步，且顺序还是先发生的在上', () => {
    const calls = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => call({ callId: id }));
    const steps = traceSteps(calls, 4);
    expect(steps.map((step) => step.id)).toEqual(['c', 'd', 'e', 'f']);
  });

  it('步数不够 limit 时全给，不补空行', () => {
    expect(traceSteps([call({ callId: 'a' })], 4)).toHaveLength(1);
  });

  it('limit 传 0 或负数时退化成「全都显示」而不是「一条都不显示」', () => {
    const calls = [call({ callId: 'a' }), call({ callId: 'b' })];
    expect(traceSteps(calls, 0)).toHaveLength(2);
    expect(traceSteps(calls, -3)).toHaveLength(2);
  });

  it('没调用过工具时是空数组（卡片不该凭空出现）', () => {
    expect(traceSteps([])).toEqual([]);
  });
});

describe('traceHeadline · 标题', () => {
  it('都显示得下就只报总数', () => {
    expect(traceHeadline(3, 3)).toBe('Agent 执行轨迹（3 步）');
  });

  it('截断了要说清「最近几步 / 一共几步」', () => {
    expect(traceHeadline(9, 4)).toBe('Agent 执行轨迹（最近 4 步 / 共 9 步）');
    expect(hiddenStepCount(9, 4)).toBe(5);
    expect(hiddenStepCount(2, 4)).toBe(0);
  });
});

describe('shorten · 一行别太长', () => {
  it('短的原样给', () => {
    expect(shorten('建好了 3 个元素。')).toBe('建好了 3 个元素。');
  });

  it('长的截断并加省略号，换行压成空格（不然一条日志会撑出好几行）', () => {
    const long = '体检完了，发现 4 处可以改进的地方：\n  2 处写着一样的内容';
    const out = shorten(long, 10);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toContain('\n');
    expect(out).toHaveLength(11);
  });

  it('limit 坏了就原样给，不要截成空串', () => {
    expect(shorten('abc', 0)).toBe('abc');
    expect(shorten('abc', Number.NaN)).toBe('abc');
  });

  it('轨迹里的每一步都受过这道闸', () => {
    const step = traceStep(call({ status: 'succeeded', result: succeeded('一'.repeat(200)) }));
    expect(step.text.length).toBeLessThanOrEqual(73);
  });
});

describe('summarizeRun · 收起时那一行写什么', () => {
  it('等待确认和已拒绝都不能显示为已执行', () => {
    expect(summarizeRun([call({ status: 'pending_approval' })]).text).toContain('等待确认');
    expect(summarizeRun([call({ status: 'rejected' })]).text).toContain('未执行');
  });

  const call = (over: Partial<ToolCallView> = {}): ToolCallView => ({
    callId: 'c1',
    name: 'create_elements',
    title: '创建元素',
    arguments: {},
    status: 'succeeded',
    ...over,
  });

  it('正常跑完：步数 + 改动处数', () => {
    const s = summarizeRun([
      call({ patch: { ops: [{}, {}] } as never }),
      call({ callId: 'c2' }),
    ]);
    expect(s.steps).toBe(2);
    expect(s.changes).toBe(2);
    expect(s.text).toContain('2 步');
    expect(s.text).toContain('2 处');
  });

  it('只查没改：说「只查看了画布」，而不是「0 处改动」', () => {
    expect(summarizeRun([call()]).text).toMatch(/只查看/);
    expect(summarizeRun([call()]).text).not.toContain('0 处');
  });

  it('还在跑的时候写成「执行中」，不假装已完成', () => {
    const s = summarizeRun([call(), call({ callId: 'c2', status: 'running' })]);
    expect(s.running).toBe(1);
    expect(s.text).toMatch(/执行中|正在/);
    expect(s.text).not.toContain('已完成');
  });

  it('有步失败要说出来 —— 收起来也不能把失败藏掉', () => {
    const s = summarizeRun([call(), call({ callId: 'c2', status: 'failed' })]);
    expect(s.failed).toBe(1);
    expect(s.text).toContain('失败');
  });

  it('一步都没走时不会写成「0 步」这种废话', () => {
    const s = summarizeRun([]);
    expect(s.steps).toBe(0);
    expect(s.text).toMatch(/没有|没/);
  });
});
