import { beforeEach, describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasStoreApi } from '../../types/canvas';
import type { ToolContext } from '../protocol';
import { MAX_HISTORY_LIMIT } from '../history';
import { MAX_HISTORY_RESULTS, summarizeHistoryTool } from './summarize-history';

let store: CanvasStoreApi;

function ctx(): ToolContext {
  return { canvas: store, actor: 'agent:local', now: () => new Date() };
}

async function run(args: unknown) {
  const v = summarizeHistoryTool.validate(args, ctx());
  if (!v.ok) return { ok: false as const, errors: v.errors };
  const result = await summarizeHistoryTool.execute(v.value, ctx());
  if (!result.ok) {
    return { ok: false as const, errors: [{ path: '', message: result.message }] };
  }
  return {
    ok: true as const,
    data: result.data,
    patch: result.patch,
    message: result.message,
  };
}

/** 造出「用户建了 2 个、Agent 改 1 次、又撤销 1 次」这样一份有层次的日志。 */
function seed(): void {
  store.setActor('user:local');
  const created = store.createElements(
    [
      { type: 'note', x: 0, y: 0, width: 200, height: 120, text: '第一张' },
      { type: 'note', x: 300, y: 0, width: 200, height: 120, text: '第二张' },
    ],
    'user',
  );
  // id 带实例标记（`n-<tag>-1`），不能再写死 'n-1' —— 从创建结果里取。
  const firstOp = created.ops[0] as { element: { id: string } };
  const firstId = firstOp.element.id;
  store.setActor('agent:local');
  store.updateElements([{ id: firstId, patch: { x: 50 } }], 'agent');
  store.setActor('user:local');
  store.undo();
}

beforeEach(() => {
  store = createCanvasStore();
});

describe('summarize_history · 入参校验', () => {
  it('参数不是对象时报错', async () => {
    const r = await run('删掉它');
    expect(r.ok).toBe(false);
  });

  it('不带参数是合法的 —— 大多数时候模型只想看最近这些', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
  });

  it('limit 不是整数时 path 指向 limit', async () => {
    const r = await run({ limit: 3.5 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]!.path).toBe('limit');
  });

  it('limit 小于 1 时报错，并说清该给多少', async () => {
    const r = await run({ limit: 0 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors[0]!.path).toBe('limit');
    expect(r.errors[0]!.message).toMatch(/1/u);
  });

  it('limit 超过上限时报 LIMIT_EXCEEDED 并带上上限数字', async () => {
    const v = summarizeHistoryTool.validate({ limit: MAX_HISTORY_RESULTS + 1 }, ctx());
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors[0]!.code).toBe('LIMIT_EXCEEDED');
    expect(v.errors[0]!.message).toContain(String(MAX_HISTORY_RESULTS));
  });

  it('上限不超过 history 模块自己的上限', () => {
    expect(MAX_HISTORY_RESULTS).toBeLessThanOrEqual(MAX_HISTORY_LIMIT);
  });
});

describe('summarize_history · 执行', () => {
  it('没有日志时照常成功，但直说没什么可总结的', async () => {
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.stats.total).toBe(0);
    expect(r.data.entries).toEqual([]);
    expect(r.message).toMatch(/还没有|没有/u);
  });

  it('把真实写过的每一条都带上', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.stats.total).toBe(store.getLog().length);
    expect(r.data.entries.length).toBeGreaterThan(0);
    expect(r.data.entries[0]!.summary).toBe(store.getLog()[0]!.summary);
  });

  it('message 里说清 Agent 改了几次、用户改了几次、撤销几次', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = r.data.stats.bySource;
    // seed() 干了三件事：一次批量建了两张便签（一条 patch，不是两条）、
    // 一次 Agent 改动、一次撤销（记成 system）。
    expect(s.user).toBe(1);
    expect(s.agent).toBe(1);
    expect(s.system).toBe(1);
    expect(r.data.stats.total).toBe(3);
    expect(r.message).toContain(String(s.agent));
    expect(r.message).toContain(String(s.user));
    expect(r.message).toContain(String(s.system));
  });

  it('message 里带上时间跨度，不然「什么时候改的」还得去翻 report', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.message).toContain(r.data.stats.firstClock);
    expect(r.message).toContain(r.data.stats.lastClock);
  });

  it('report 是给人看的那段纯文本，模型可以直接改写它', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.report).toContain('次改动');
    expect(r.data.report).not.toContain('**');
  });

  it('limit 只影响列出多少条，不影响统计数字', async () => {
    seed();
    const total = store.getLog().length;
    const r = await run({ limit: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.entries).toHaveLength(1);
    expect(r.data.stats.total).toBe(total);
    expect(r.data.stats.shown).toBe(1);
  });

  it('limit 被截断时 message 里说明只列了最近的几条', async () => {
    seed();
    const r = await run({ limit: 1 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.message).toMatch(/最近|最新的|只列/u);
  });

  it('每次都重新读日志，不缓存 —— 同一轮里连着问两次应该看到新改动', async () => {
    seed();
    const first = await run({});
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    store.setActor('user:local');
    store.createElements([{ type: 'note', x: 9, y: 9, width: 100, height: 80, text: '后来加的' }], 'user');

    const second = await run({});
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.data.stats.total).toBe(first.data.stats.total + 1);
  });

  it('patch 恒为 null —— 只看不写的东西不进撤销栈', async () => {
    seed();
    const r = await run({});
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toBeNull();
  });

  it('调用前后画布和日志一个字节都没变', async () => {
    seed();
    const docBefore = JSON.stringify(store.getDoc());
    const logBefore = store.getLog().length;
    const historyBefore = store.getHistory().length;

    await run({});

    expect(JSON.stringify(store.getDoc())).toBe(docBefore);
    expect(store.getLog()).toHaveLength(logBefore);
    expect(store.getHistory()).toHaveLength(historyBefore);
  });
});

describe('summarize_history · 元数据', () => {
  it('名字、标题、风险等级', () => {
    expect(summarizeHistoryTool.name).toBe('summarize_history');
    expect(summarizeHistoryTool.title).toMatch(/总结|汇总/u);
    expect(summarizeHistoryTool.risk).toBe('low');
    expect(summarizeHistoryTool.requiresConfirmation).toBe(false);
  });

  it('描述里必须说清它不改画布 —— 否则模型会以为要弹确认', () => {
    expect(summarizeHistoryTool.description).toMatch(/不会改|不改|只读/u);
    expect(summarizeHistoryTool.description).toMatch(/历史|日志|改动记录/u);
  });

  it('没有必填参数', () => {
    expect(summarizeHistoryTool.parameters.required).toEqual([]);
    expect(summarizeHistoryTool.parameters.additionalProperties).toBe(false);
  });
});
