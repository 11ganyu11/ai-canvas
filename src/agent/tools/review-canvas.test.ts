/**
 * review_canvas 工具的行为契约。
 *
 * 和 search_elements 一样是只读的，所以同样钉死两件事：patch 必须是 null、
 * 调用前后画布和操作日志一个字节都不能变。
 *
 * 另外它多一层：`kinds` 过滤。模型经常只想看某一类问题，过滤写错的话
 * 会静默返回空结果 —— 模型会以为「画布没问题」，其实只是筛错了。
 * 所以不认识的 kind 必须是**报错**，不是忽略。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { CanvasDoc, CanvasStoreApi, ShapeElement } from '../../types/canvas';
import type { ToolContext, ToolResult, ValidationIssue, ValidationResult } from '../protocol';
import type { Finding, FindingKind } from '../analysis';
import { createToolRegistry } from './registry';
import { createReviewCanvasTool, reviewCanvasTool } from './review-canvas';

/* ------------------------------------------------------------ 测试基建 ---- */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const FROZEN = new Date('2026-01-01T00:00:00.000Z');

function fixtureStore(): CanvasStoreApi {
  const doc = JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
  return createCanvasStore({ doc });
}

/** 一张乱七八糟的画布：两处重复、一堆孤立、还差一点点对齐。 */
function messyStore(): CanvasStoreApi {
  const make = (id: string, x: number, y: number, text: string): ShapeElement => ({
    id,
    type: 'shape',
    shape: 'rect',
    x,
    y,
    width: 160,
    height: 60,
    rotation: 0,
    text,
    z: 1,
    style: {},
    meta: { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' },
  });
  return createCanvasStore({
    doc: {
      schemaVersion: 1,
      id: 'doc-messy',
      title: '乱画布',
      elements: [make('s1', 100, 0, '提交'), make('s2', 103, 200, '提交'), make('s3', 400, 0, '孤零零')],
      viewport: { x: 0, y: 0, zoom: 1 },
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  });
}

function makeCtx(canvas: CanvasStoreApi): ToolContext {
  return { canvas, actor: 'agent:mock', now: () => FROZEN };
}

function errorsOf(args: unknown, canvas: CanvasStoreApi = fixtureStore()): ValidationIssue[] {
  const v: ValidationResult<unknown> = reviewCanvasTool.validate(args, makeCtx(canvas));
  if (v.ok) throw new Error(`期望校验失败，但它通过了：${JSON.stringify(v.value)}`);
  return v.errors;
}

async function call(canvas: CanvasStoreApi, args: unknown): Promise<ToolResult> {
  const reg = createToolRegistry();
  reg.register(reviewCanvasTool);
  return reg.invoke({ id: 'call-1', name: 'review_canvas', arguments: args }, makeCtx(canvas));
}

function expectOk(r: ToolResult): ToolResult & { ok: true } {
  if (!r.ok) throw new Error(`期望成功，但它失败了：${r.error.code} ${r.error.message}`);
  return r;
}

interface ReviewData {
  findings: Finding[];
  stats: { elementCount: number; geometricCount: number; connectorCount: number; isolatedCount: number };
  report: string;
}

function dataOf(r: ToolResult): ReviewData {
  return expectOk(r).data as ReviewData;
}

/* ============================================================ 入参校验 ==== */

describe('review_canvas · 入参', () => {
  it('什么参数都不给是合法的 —— 默认体检全部四类', async () => {
    const data = dataOf(await call(messyStore(), {}));
    expect(data.findings.length).toBeGreaterThan(0);
  });

  it('参数不是对象要报错', () => {
    expect(errorsOf('体检一下')[0]!.message).toMatch(/对象/);
  });

  it('kinds 不是数组要报错，而且 path 指到 kinds', () => {
    const err = errorsOf({ kinds: 'duplicate' })[0]!;
    expect(err.path).toBe('kinds');
    expect(err.message).toMatch(/数组/);
  });

  it('不认识的 kind 要报错，还要把认得的列出来 —— 静默忽略会让模型以为画布没问题', () => {
    const err = errorsOf({ kinds: ['duplicate', '乱七八糟'] })[0]!;
    expect(err.path).toBe('kinds[1]');
    expect(err.message).toContain('乱七八糟');
    expect(err.message).toContain('duplicate');
  });

  it('kinds 空数组要报错 —— 那等于什么都不查，不如直说不查', () => {
    const err = errorsOf({ kinds: [] })[0]!;
    expect(err.path).toBe('kinds');
    expect(err.message).toMatch(/空/);
  });

  it('重复的 kind 去重，不当错误', async () => {
    const data = dataOf(await call(messyStore(), { kinds: ['duplicate', 'duplicate'] }));
    expect(data.findings.every((f) => f.kind === 'duplicate')).toBe(true);
  });

  it('四个 kind 都是合法值', async () => {
    const kinds: FindingKind[] = ['isolated', 'duplicate', 'overlap', 'nearly_aligned'];
    const data = dataOf(await call(messyStore(), { kinds }));
    expect(data.findings.length).toBeGreaterThan(0);
  });
});

/* ============================================================== 执行 ==== */

describe('review_canvas · 执行', () => {
  it('脏画布能查出问题，而且四类里至少有三类命中', async () => {
    const data = dataOf(await call(messyStore(), {}));
    const kinds = new Set(data.findings.map((f) => f.kind));
    expect(kinds.has('duplicate')).toBe(true);
    expect(kinds.has('isolated')).toBe(true);
    expect(kinds.size).toBeGreaterThanOrEqual(3);
  });

  it('kinds 真的能筛：只要 duplicate 就一条别的都没有', async () => {
    const data = dataOf(await call(messyStore(), { kinds: ['duplicate'] }));
    expect(data.findings).toHaveLength(1);
    expect(data.findings[0]!.kind).toBe('duplicate');
  });

  it('fixture 里那个孤立便签会被点出来，但标题文本不会', async () => {
    const data = dataOf(await call(fixtureStore(), {}));
    // 缩略图夹具里 n1（便签）确实一条线都没连 —— 这是真结论，不是噪音。
    // t1（标题文本）同样是 0 度，但它不该被算成问题。
    expect(data.findings).toHaveLength(1);
    expect(data.findings[0]!.kind).toBe('isolated');
    expect(data.findings[0]!.elementIds).toEqual(['n1']);
  });

  it('统计数字对得上 fixture', async () => {
    const data = dataOf(await call(fixtureStore(), {}));
    expect(data.stats).toEqual({
      elementCount: 7,
      geometricCount: 5,
      connectorCount: 2,
      // 只算图形和便签：t1 是标题文本，它不连线是正常的
      isolatedCount: 1,
    });
  });

  it('report 是一段能直接读的中文，带上了统计和 id', async () => {
    const data = dataOf(await call(messyStore(), { kinds: ['duplicate'] }));
    expect(data.report).toContain('3');
    expect(data.report).toContain('s1');
  });

  it('一条结论都没有的 report 说「没发现」', async () => {
    const data = dataOf(await call(fixtureStore(), { kinds: ['duplicate', 'overlap'] }));
    expect(data.findings).toEqual([]);
    expect(data.report).toContain('没发现');
  });

  it('结论里的每条都带 id、标题、细节、建议 —— 少一样模型就只能猜', async () => {
    const data = dataOf(await call(messyStore(), { kinds: ['duplicate'] }));
    const f = data.findings[0]!;
    expect(f.elementIds.length).toBeGreaterThan(0);
    expect(f.title.length).toBeGreaterThan(0);
    expect(f.detail.length).toBeGreaterThan(20);
    expect(f.suggestion.length).toBeGreaterThan(5);
    expect(['info', 'warn']).toContain(f.severity);
  });
});

/* ====================================================== 只读性是硬要求 ==== */

describe('review_canvas · 只读', () => {
  it('patch 是 null —— 它不产生任何可撤销的改动', async () => {
    const r = expectOk(await call(messyStore(), {}));
    expect(r.patch).toBeNull();
  });

  it('调用前后画布一个字节都没变', async () => {
    const store = messyStore();
    const before = JSON.stringify(store.getDoc());
    await call(store, {});
    expect(JSON.stringify(store.getDoc())).toBe(before);
  });

  it('不写操作日志、不压撤销栈 —— 看一眼画布不该留下痕迹', async () => {
    const store = messyStore();
    await call(store, {});
    expect(store.getLog()).toHaveLength(0);
    expect(store.getHistory()).toHaveLength(0);
  });

  it('report 里拿着的是快照，改它不影响画布', async () => {
    const store = messyStore();
    const data = dataOf(await call(store, { kinds: ['duplicate'] }));
    data.findings[0]!.elementIds.push('伪造的-id');
    expect(JSON.stringify(store.getDoc())).not.toContain('伪造的-id');
  });
});

/* ============================================================== 元数据 ==== */

describe('review_canvas · 元数据', () => {
  it('名字、标题、描述都在', () => {
    expect(reviewCanvasTool.name).toBe('review_canvas');
    expect(reviewCanvasTool.title.length).toBeGreaterThan(0);
    expect(reviewCanvasTool.description.length).toBeGreaterThan(30);
  });

  it('描述里必须说清它不改画布 —— 不然模型会担心调它就把画布弄乱了', () => {
    expect(reviewCanvasTool.description).toMatch(/不会改|不改|只读/);
  });

  it('描述里要提到它查的是孤立/重复/重叠/对齐这几类', () => {
    expect(reviewCanvasTool.description).toMatch(/孤立/);
    expect(reviewCanvasTool.description).toMatch(/重复/);
  });

  it('低风险、不需要二次确认', () => {
    expect(reviewCanvasTool.risk).toBe('low');
    expect(reviewCanvasTool.requiresConfirmation).toBe(false);
  });

  it('入参 schema 是封闭对象，没有必填项', () => {
    const p = reviewCanvasTool.parameters;
    expect(p.type).toBe('object');
    expect(p.required ?? []).toEqual([]);
    expect(p.additionalProperties).toBe(false);
    expect(Object.keys(p.properties ?? {})).toEqual(['kinds']);
  });

  it('kinds 的枚举和 FindingKind 对得上，少一个模型就永远查不到那一类', () => {
    const kinds = reviewCanvasTool.parameters.properties!['kinds']!;
    expect(kinds.items?.enum).toEqual([
      'isolated',
      'duplicate',
      'overlap',
      'hierarchy',
      'nearly_aligned',
    ]);
  });

  it('createReviewCanvasTool() 造出来的实例和默认那个行为一致', async () => {
    const custom = createReviewCanvasTool();
    const a = custom.validate({}, makeCtx(messyStore()));
    const b = reviewCanvasTool.validate({}, makeCtx(messyStore()));
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
  });
});

/* -------------------------------------------------- 统计数字和筛选无关 ---- */

describe('review_canvas · 统计数字', () => {
  it('kinds 只影响列出来的结论，不影响统计 —— 统计说的是整张画布', async () => {
    const store = fixtureStore();
    const r = (await reviewCanvasTool.execute({ kinds: ['duplicate'] }, makeCtx(store))) as ToolResult<{
      stats: { elementCount: number; isolatedCount: number };
      findings: Finding[];
      report: string;
    }>;

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 夹具里没有重复内容，所以筛完一条结论都没有……
    expect(r.data.findings).toEqual([]);
    // ……但统计不能跟着变成 0：画布上确实有 7 个元素、确实有 1 个孤立便签。
    // 让 stats 跟着筛选走，模型会以为「画布干净得很」，那是最坏的一种错。
    expect(r.data.stats.elementCount).toBe(7);
    expect(r.data.stats.isolatedCount).toBe(1);
  });

  it('report 说的是筛过的那部分（模型要的是它问的那一类），和 stats 分工不同', async () => {
    const store = fixtureStore();
    const r = (await reviewCanvasTool.execute({ kinds: ['duplicate'] }, makeCtx(store))) as ToolResult<{
      report: string;
    }>;

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 筛选之后一条结论都没有 —— report 如实说「没发现什么」，
    // 而 stats 里那个 1 仍然在，提醒模型画布并不是真的干净。
    expect(r.data.report).toContain('没发现什么要改的地方');
    expect(r.data.report).not.toContain('便签没有连任何线');
  });
});

