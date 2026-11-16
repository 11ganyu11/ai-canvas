import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import { CANVAS_SCHEMA_VERSION } from '../../types/canvas';
import type { CanvasDoc, CanvasElement, CanvasStoreApi } from '../../types/canvas';
import { createKeywordRetriever, queryTerms, scoreElement } from './retriever';

/* ============================================================ 测试基建 ==== */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

function loadFixture(): CanvasDoc {
  return JSON.parse(readFileSync(resolve(repoRoot, 'fixtures/sample-canvas.json'), 'utf8')) as CanvasDoc;
}

/** 样例画布：t1 标题「用户登录流程」、s1「开始」、s2 菱形「凭证有效？」、s3「进入首页」、n1 便签、c1/c2 连线。 */
function fixtureStore(): CanvasStoreApi {
  return createCanvasStore({ doc: loadFixture() });
}

const TS = '2026-01-01T00:00:00.000Z';

/** 造一个元素。meta 是必需的，漏了 tsc 会报（夹具里也都有）。 */
function el(spec: Record<string, unknown>): CanvasElement {
  return { ...spec, style: {}, meta: { createdAt: TS, updatedAt: TS } } as unknown as CanvasElement;
}

function docWith(elements: CanvasElement[]): CanvasDoc {
  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    id: 'doc-r',
    title: '检索测试',
    elements,
    viewport: { x: 0, y: 0, zoom: 1 },
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function idsOf(digests: { id: string }[]): string[] {
  return digests.map((d) => d.id);
}

/* ======================================================== queryTerms ==== */

describe('queryTerms · 把一句话切成能查的词', () => {
  it('空查询切出空数组', () => {
    expect(queryTerms('')).toEqual([]);
    expect(queryTerms('   ')).toEqual([]);
  });

  it('中文没有空格，切成二元组 —— 否则整句话会当成一个词，什么也查不到', () => {
    // 「开始」这两个字必须能单独成为一个词，不然「那开始的框」查不到叫「开始」的元素
    expect(queryTerms('开始')).toEqual(['开始']);
    expect(queryTerms('进入首页')).toContain('首页');
  });

  it('长句里的相邻两字都能成为词', () => {
    const terms = queryTerms('把开始那个框删掉');
    expect(terms).toContain('开始');
    expect(terms).toContain('删掉');
  });

  it('单个汉字也算一个词', () => {
    expect(queryTerms('圆')).toEqual(['圆']);
  });

  it('英文按词切，并且统一转小写', () => {
    expect(queryTerms('Login Flow')).toEqual(['login', 'flow']);
  });

  it('数字连着字母算一个词（K2、v4 这种）', () => {
    expect(queryTerms('升级 k2 版本')).toContain('k2');
  });

  it('标点当成分隔符，不混进词里', () => {
    expect(queryTerms('开始, 结束')).toEqual(['开始', '结束']);
    expect(queryTerms('凭证有效？')).not.toContain('？');
  });

  it('同一个词只留一份', () => {
    expect(queryTerms('开始 开始')).toEqual(['开始']);
  });
});

/* ==================================================== scoreElement ====== */

describe('scoreElement · 打分', () => {
  const store = fixtureStore();
  const byId = (id: string): CanvasElement => {
    const el = store.getElement(id);
    if (el === undefined) throw new Error(`夹具里没有 ${id}`);
    return el;
  };

  it('完全不相干的查询得 0 分', () => {
    expect(scoreElement(byId('s1'), queryTerms('数据库索引优化'))).toBe(0);
  });

  it('文字命中得分最高', () => {
    const hit = scoreElement(byId('s1'), queryTerms('开始'));
    expect(hit).toBeGreaterThan(0);
    expect(hit).toBeGreaterThan(scoreElement(byId('c1'), queryTerms('c1')));
  });

  it('id 命中也有分，但比文字低', () => {
    const byIdScore = scoreElement(byId('c1'), queryTerms('c1'));
    expect(byIdScore).toBeGreaterThan(0);
    expect(byIdScore).toBeLessThan(scoreElement(byId('s1'), queryTerms('开始')));
  });

  it('按类型名能找到 —— 便签的文字里并没有「便签」两个字', () => {
    // n1 的文字是「连续失败 3 次锁定账号 15 分钟」，一个「便签」都没有
    expect(byId('n1').type).toBe('note');
    expect(scoreElement(byId('n1'), queryTerms('便签'))).toBeGreaterThan(0);
  });

  it('形状的具体种类也能查 —— 「菱形」比「形状」更准', () => {
    const diamond = byId('s2');
    expect(scoreElement(diamond, queryTerms('菱形'))).toBeGreaterThan(0);
  });

  it('连线也能按名字查到', () => {
    expect(byId('c1').type).toBe('connector');
    expect(scoreElement(byId('c1'), queryTerms('连线'))).toBeGreaterThan(0);
  });

  it('一个词都不命中就是 0 分', () => {
    expect(scoreElement(byId('s1'), ['zzz'])).toBe(0);
  });
});

/* ================================================== createKeywordRetriever */

describe('createKeywordRetriever · 检索', () => {
  it('kind 是 keyword —— 上层靠它决定要不要注入语义检索', () => {
    expect(createKeywordRetriever().kind).toBe('keyword');
  });

  it('空查询返回空数组，不是全量', async () => {
    const store = fixtureStore();
    expect(await createKeywordRetriever().search('', store)).toEqual([]);
    expect(await createKeywordRetriever().search('   ', store)).toEqual([]);
  });

  it('按文字找到具体元素', async () => {
    const found = await createKeywordRetriever().search('凭证', fixtureStore());
    expect(idsOf(found)).toEqual(['s2']);
  });

  it('中英混排、带标点的整句也能找到', async () => {
    const found = await createKeywordRetriever().search('把开始那个框删掉', fixtureStore());
    expect(idsOf(found)).toContain('s1');
  });

  it('按类型名找一批：问「便签」只回便签', async () => {
    const found = await createKeywordRetriever().search('便签', fixtureStore());
    expect(idsOf(found)).toEqual(['n1']);
  });

  it('命中的排在前面，不命中的不出现', async () => {
    const found = await createKeywordRetriever().search('进入首页', fixtureStore());
    expect(idsOf(found)[0]).toBe('s3');
    expect(idsOf(found)).not.toContain('n1');
  });

  it('多个词都命中的排在只命中一个的前面', async () => {
    const store = createCanvasStore({
      doc: docWith([
        el({ id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 20, rotation: 0, text: '登录 注册', z: 0 }),
        el({ id: 'b', type: 'text', x: 0, y: 40, width: 100, height: 20, rotation: 0, text: '登录 帮助', z: 1 }),
        el({ id: 'c', type: 'text', x: 0, y: 80, width: 100, height: 20, rotation: 0, text: '关于我们', z: 2 }),
      ]),
    });

    const found = await createKeywordRetriever().search('登录 注册', store);
    expect(idsOf(found)).toEqual(['a', 'b']);
  });

  it('大小写不敏感', async () => {
    const store = createCanvasStore({
      doc: docWith([
        el({ id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 20, rotation: 0, text: 'Login Flow', z: 0 }),
      ]),
    });

    expect(idsOf(await createKeywordRetriever().search('login', store))).toEqual(['a']);
    expect(idsOf(await createKeywordRetriever().search('LOGIN', store))).toEqual(['a']);
  });

  it('连线的标签也进检索', async () => {
    // 夹具里 c1 没标签、c2 的标签是「是」。所以查「是」只该回 c2。
    const store = fixtureStore();
    const c1 = store.getElement('c1');
    const c2 = store.getElement('c2');
    expect(c1?.type === 'connector' ? c1.label : null).toBe('');
    expect(c2?.type === 'connector' ? c2.label : null).toBe('是');

    const found = await createKeywordRetriever().search('是', store);
    expect(idsOf(found)).toEqual(['c2']);
  });

  it('limit 生效，而且截的是分数最高的那几个', async () => {
    const store = createCanvasStore({
      doc: docWith([
        el({ id: 'a', type: 'text', x: 0, y: 0, width: 100, height: 20, rotation: 0, text: '甲', z: 0 }),
        el({ id: 'b', type: 'text', x: 0, y: 40, width: 100, height: 20, rotation: 0, text: '乙', z: 1 }),
        el({ id: 'c', type: 'text', x: 0, y: 80, width: 100, height: 20, rotation: 0, text: '丙', z: 2 }),
      ]),
    });

    // 「文本」是三个元素共同的类型名，所以三个都命中
    const all = await createKeywordRetriever().search('文本', store);
    expect(all).toHaveLength(3);
    expect(idsOf(await createKeywordRetriever().search('文本', store, 2))).toEqual(['a', 'b']);
  });

  it('limit 是 0 的时候返回空 —— 不是「不限量」', async () => {
    expect(await createKeywordRetriever().search('凭证', fixtureStore(), 0)).toEqual([]);
  });

  it('负数 limit 也当 0 处理，不报错', async () => {
    // 用 3 个命中来测：只有 1 个命中时 slice(0, -3) 恰好也是空数组，
    // 那样这条断言会在「没做非负钳制」的实现上照样通过 —— 等于没测。
    const store = fixtureStore();
    expect(await createKeywordRetriever().search('形状', store)).toHaveLength(3);
    expect(await createKeywordRetriever().search('形状', store, -2)).toEqual([]);
  });

  it('所有词都命中（哪怕只是类型名）排在只命中一部分的前面', async () => {
    // box 是矩形，类型名「形状 矩形」两个词都占；note1 的文字里只有「形状」。
    // 不显得分：box 靠类型名拿 1+1=2，note1 靠文字拿 3 —— note1 反而在前。
    // 加上「全命中」的加分，box 4 分反超。用户问「矩形」，该先给他矩形。
    const store = createCanvasStore({
      doc: docWith([
        el({ id: 'box', type: 'shape', shape: 'rect', x: 0, y: 0, width: 80, height: 40, rotation: 0, text: '无关', z: 0 }),
        el({ id: 'note1', type: 'note', x: 0, y: 80, width: 80, height: 40, rotation: 0, text: '形状说明', z: 1 }),
      ]),
    });

    expect(idsOf(await createKeywordRetriever().search('形状 矩形', store))).toEqual(['box', 'note1']);
  });

  it('同一个元素不会重复出现', async () => {
    const found = await createKeywordRetriever().search('开始 开始 开始', fixtureStore());
    expect(new Set(idsOf(found)).size).toBe(idsOf(found).length);
  });

  it('返回的是 digest，不是元素本身 —— 上层拿它拼上下文', async () => {
    const found = await createKeywordRetriever().search('凭证', fixtureStore());
    const first = found[0];
    expect(first).toBeDefined();
    expect(Object.keys(first!).sort()).toEqual(
      expect.arrayContaining(['bounds', 'degree', 'id', 'text', 'type']),
    );
    expect(first!.bounds.width).toBe(160);
  });

  it('检索不改画布', async () => {
    const store = fixtureStore();
    const before = JSON.stringify(store.getDoc());
    await createKeywordRetriever().search('开始', store);
    expect(JSON.stringify(store.getDoc())).toBe(before);
    expect(store.getLog()).toHaveLength(0);
  });

  it('空画布上查什么都是空数组', async () => {
    const store = createCanvasStore({ doc: docWith([]) });
    expect(await createKeywordRetriever().search('开始', store)).toEqual([]);
  });

  it('分数一样时按 id 排序 —— 结果必须稳定，否则每次刷新顺序都在变', async () => {
    const mk = (id: string, z: number): CanvasElement =>
      el({ id, type: 'text', x: 0, y: z * 40, width: 100, height: 20, rotation: 0, text: '同名', z });
    const store = createCanvasStore({ doc: docWith([mk('c', 0), mk('a', 1), mk('b', 2)]) });
    expect(idsOf(await createKeywordRetriever().search('同名', store))).toEqual(['a', 'b', 'c']);
  });

  it('支持把 limit 设在工厂上', async () => {
    const retriever = createKeywordRetriever({ limit: 1 });
    expect(idsOf(await retriever.search('文本', fixtureStore()))).toEqual(['t1']);
  });
});
