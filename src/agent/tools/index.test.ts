/**
 * 工具装配点。
 *
 * `createToolRegistry()` 本身**不硬编码任何工具**（这是刻意的：新增工具不该去改 registry），
 * 所以需要一个地方把这一批工具装到一起。这个文件就是那个地方 ——
 * app 里只 import 它，测试里只 import 它，文档里说的「5 个工具」也是它。
 *
 * 这里还替模型挡一道：**给模型看的工具清单不能有重名、不能缺描述**。
 * 少一个工具不会有任何报错，模型只会安静地不用它 —— 那是最难查的一类 bug。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { createCanvasStore } from '../../canvas/store';
import type { ToolContext, ToolError, ToolResult } from '../protocol';
import { ALL_TOOLS, createDefaultToolRegistry, TOOL_NAMES } from './index';

/* ------------------------------------------------------------ 测试基建 ---- */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');

function makeCtx(): ToolContext {
  return { canvas: createCanvasStore(), actor: 'agent:mock', now: () => new Date('2026-01-01T00:00:00.000Z') };
}

function expectFail(r: ToolResult): ToolError {
  if (r.ok) throw new Error(`期望失败，但它成功了：${JSON.stringify(r.data)}`);
  return r.error;
}

/* ============================================================ 装配清单 ==== */

describe('工具装配 · 清单', () => {
  it('课程要求的那 5 个工具一个都不少', () => {
    // 用 arrayContaining 而不是 toEqual：课程点名的是这 5 个，但装配清单里
    // 可以也有我们自己加的工具（search_elements）。少一个才是失败。
    expect([...TOOL_NAMES]).toEqual(
      expect.arrayContaining([
        'arrange_elements',
        'connect_elements',
        'create_elements',
        'delete_elements',
        'update_elements',
      ]),
    );
  });

  it('多出来的工具：五个只读的 + 一个「只挪位置」的', () => {
    const extra = TOOL_NAMES.filter(
      (n) =>
        !['arrange_elements', 'connect_elements', 'create_elements', 'delete_elements', 'update_elements'].includes(n),
    );
    expect(extra).toEqual([
      'set_plan',
      'render_surface',
      'search_elements',
      'review_canvas',
      'summarize_history',
      'tidy_canvas',
    ]);
    // tidy_canvas 会挪元素（返回可撤销的 patch），所以它不属于「只读」那一组 ——
    // 但它也不增不删，风险仍是 low、也不该弹二次确认。
    const readOnly = extra.filter((n) => n !== 'tidy_canvas');
    for (const name of readOnly) {
      const tool = ALL_TOOLS.find((t) => t.name === name)!;
      expect(tool.risk, `${name} 的风险等级`).toBe('low');
      expect(tool.requiresConfirmation, `${name} 要不要二次确认`).toBe(false);
      expect(tool.description, `${name} 的描述要说清它不改画布`).toMatch(/不会改|不改|只读/);
    }
    const tidy = ALL_TOOLS.find((t) => t.name === 'tidy_canvas')!;
    expect(tidy.risk).toBe('low');
    expect(tidy.requiresConfirmation).toBe(false);
    expect(tidy.description).toMatch(/不增不删/);
  });

  it('ALL_TOOLS 的 name 和 TOOL_NAMES 对得上，一个不多一个不少', () => {
    expect(ALL_TOOLS.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('没有重名 —— 重名的那个会永远不生效，而且不报错', () => {
    const names = ALL_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('每个工具都有名字、标题、描述', () => {
    for (const t of ALL_TOOLS) {
      expect(t.name, `${t.name} 的 name`).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(t.title.length, `${t.name} 的 title`).toBeGreaterThan(0);
      expect(t.description.length, `${t.name} 的 description`).toBeGreaterThan(30);
    }
  });

  it('每个工具的描述都写清了它跟别的工具的区别（不是一句话糊弄）', () => {
    for (const t of ALL_TOOLS) {
      // 只讲「我能做什么」不够，模型要靠描述在 5 个工具里选对那一个。
      expect(t.description.length, `${t.name} 的描述太短，模型选不对`).toBeGreaterThan(40);
      // summarize_history 讲的是「改动历史」，硬塞「元素」两个字反而写不自然。
      if (t.name !== 'summarize_history') {
        expect(t.description, `${t.name} 的描述里应当出现「元素」`).toContain('元素');
      }
    }
  });

  it('每个工具的入参都是对象 schema（无参工具也要显式关掉多余字段）', () => {
    for (const t of ALL_TOOLS) {
      expect(t.parameters.type, `${t.name}`).toBe('object');
      const fields = Object.keys(t.parameters.properties).length;
      if (fields === 0) {
        // review_canvas 之外的无参工具：必须是「没有必填、也不接受多余字段」
        expect(t.parameters.required, `${t.name}`).toEqual([]);
        expect(t.parameters.additionalProperties, `${t.name}`).toBe(false);
      }
    }
  });

  it('每个工具的风险等级都是合法的', () => {
    for (const t of ALL_TOOLS) {
      expect(['low', 'medium', 'high'], `${t.name}`).toContain(t.risk);
      expect(typeof t.requiresConfirmation, `${t.name}`).toBe('boolean');
    }
  });

  it('破坏性的删除工具必须有二次确认', () => {
    const del = ALL_TOOLS.find((t) => t.name === 'delete_elements');
    expect(del?.risk).toBe('high');
    expect(del?.requiresConfirmation).toBe(true);
  });

  it('纯位置调整的工具不需要二次确认（一键撤销就够）', () => {
    const arr = ALL_TOOLS.find((t) => t.name === 'arrange_elements');
    expect(arr?.requiresConfirmation).toBe(false);
  });
});

/* ============================================================ 装进注册表 ==== */

describe('工具装配 · 注册表', () => {
  it('createDefaultToolRegistry() 里 5 个工具都能 get 到', () => {
    const reg = createDefaultToolRegistry();
    for (const name of TOOL_NAMES) {
      expect(reg.get(name), `${name} 没注册进去`).toBeDefined();
    }
    expect(reg.list()).toHaveLength(TOOL_NAMES.length);
  });

  it('toModelSpec() 吐出全部 5 个，而且只吐三项', () => {
    const reg = createDefaultToolRegistry();
    const specs = reg.toModelSpec();

    expect(specs.map((s) => s.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const s of specs) {
      expect(Object.keys(s).sort()).toEqual(['description', 'name', 'parameters']);
    }
  });

  it('不认识的名字 → TOOL_NOT_FOUND，不是崩掉', async () => {
    const reg = createDefaultToolRegistry();
    const r = await reg.invoke({ id: 'c1', name: 'teleport_elements', arguments: {} }, makeCtx());
    expect(expectFail(r).code).toBe('TOOL_NOT_FOUND');
  });

  it('每个工具都能真的被调起来（空参数下要么校验报错、要么正常执行，绝不崩溃）', async () => {
    const reg = createDefaultToolRegistry();
    // review_canvas 是**无参**工具：空参数是它的正常用法，会真的跑完并返回结果。
    // 其余工具都要必填参数，空参数必须得到 VALIDATION_FAILED 而不是抛异常。
    const argless = new Set(['review_canvas', 'summarize_history', 'tidy_canvas']);
    for (const name of TOOL_NAMES) {
      const r = await reg.invoke({ id: `c-${name}`, name, arguments: {} }, makeCtx());
      if (argless.has(name)) {
        expect(r.ok, `${name} 空参数应当正常执行`).toBe(true);
        continue;
      }
      expect(r.ok, `${name} 用空参数竟然成功了`).toBe(false);
      if (!r.ok) {
        expect(r.error.code, `${name} 的错误码`).toBe('VALIDATION_FAILED');
      }
    }
  });

  it('两次调用拿到的是两个独立的注册表（不会互相污染）', () => {
    const a = createDefaultToolRegistry();
    const b = createDefaultToolRegistry();
    a.unregister('create_elements');
    expect(a.get('create_elements')).toBeUndefined();
    expect(b.get('create_elements')).toBeDefined();
  });
});

/* ============================================================ 文档一致 ==== */

describe('工具装配 · 和文档对得上', () => {
  it('CONTRACT.md 里提到的工具名，代码里都得有', () => {
    const md = readFileSync(resolve(repoRoot, 'docs/CONTRACT.md'), 'utf8');
    for (const name of TOOL_NAMES) {
      expect(md, `CONTRACT.md 里没写 ${name}`).toContain(name);
    }
  });
});
